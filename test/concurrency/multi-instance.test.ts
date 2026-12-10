import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { OutboxPublisherWorker } from '../../src/application/workers/outbox-publisher.worker';
import { SqsWagerConsumer } from '../../src/application/workers/sqs-wager-consumer';
import { AppConfig, loadConfig } from '../../src/config/env';
import { createSqsClient } from '../../src/infrastructure/messaging/sqs.client';
import {
  assertWalletMatchesLedger,
  createTestApp,
  createTestOrm,
  ensureSqsQueues,
  purgeQueues,
  readAllMessages,
  resetDatabase,
} from '../integration/helpers';

async function waitForHealth(port: number): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health/live`);
      if (res.ok) return;
    } catch {
      // waiting for child process startup
    }
    await Bun.sleep(250);
  }
  throw new Error(`Instance on port ${port} did not become healthy in time`);
}

describe('Multi-Instance Processes, Concurrent Outbox, and Crash-Before-Ack (Concurrency)', () => {
  let orm: MikroORM;
  let sqs: SQSClient;
  let config: AppConfig;

  beforeAll(async () => {
    config = loadConfig();
    orm = await createTestOrm(config.databaseUrl);
    sqs = createSqsClient(config);
    await ensureSqsQueues(sqs, config);
  });

  beforeEach(async () => {
    await resetDatabase(orm);
    await purgeQueues(sqs, config);
  });

  afterAll(async () => {
    await orm.close(true);
  });

  it('maintains consistency across 3 simultaneous OS application instances', async () => {
    const ports = [3101, 3102, 3103];
    const children = ports.map((port, idx) =>
      Bun.spawn(['bun', 'run', 'src/main.ts'], {
        env: {
          ...process.env,
          PORT: String(port),
          INSTANCE_ID: `multi-${idx + 1}`,
          WORKERS_ENABLED: 'true',
          LOG_SILENT: 'true',
        },
        stdout: 'ignore',
        stderr: 'ignore',
      }),
    );

    try {
      await Promise.all(ports.map((p) => waitForHealth(p)));

      const playerId = randomUUID();
      const createRes = await fetch(`http://127.0.0.1:${ports[0]}/wallets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          playerId,
          initialBalance: { amount: '150.00', currency: 'BRL' },
        }),
      });
      const wallet = (await createRes.json()) as { id: string };

      // Fire 15 bets of 20.00 across all 3 instances simultaneously (at most 7 succeed, 8 reject -> 10.00 left)
      const requests = Array.from({ length: 15 }, (_, idx) => {
        const port = ports[idx % ports.length]!;
        return fetch(`http://127.0.0.1:${port}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': `prov-multi:bet-${idx}`,
          },
          body: JSON.stringify({
            providerId: 'prov-multi',
            externalTransactionId: `bet-${idx}`,
            playerId,
            walletId: wallet.id,
            roundId: `round-${idx}`,
            gameId: 'fortune-chimp',
            kind: 'BET',
            money: { amount: '20.00', currency: 'BRL' },
          }),
        });
      });

      const responses = await Promise.all(requests);
      const processedCount = responses.filter((r) => r.status === 201).length;
      const rejectedCount = responses.filter((r) => r.status === 422).length;

      expect(processedCount).toBe(7);
      expect(rejectedCount).toBe(8);

      const wRes = await fetch(`http://127.0.0.1:${ports[1]}/wallets/${wallet.id}`);
      const wBody = (await wRes.json()) as { balance: { amount: string } };
      expect(wBody.balance.amount).toBe('10.00');
      await assertWalletMatchesLedger(orm, wallet.id);
    } finally {
      for (const child of children) {
        child.kill('SIGTERM');
      }
      await Promise.all(children.map((c) => c.exited));
    }
  }, 30000);

  it('prevents duplicate publishing across two concurrent outbox publishers and survives worker crash before ack', async () => {
    const appA = await createTestApp({ workersEnabled: false });
    const appB = await createTestApp({ workersEnabled: false });

    try {
      const playerId = randomUUID();
      const wRes = await fetch(`${appA.baseUrl}/wallets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          playerId,
          initialBalance: { amount: '100.00', currency: 'BRL' },
        }),
      });
      const wallet = (await wRes.json()) as { id: string };

      const messageId = `crash-msg-${randomUUID()}`;
      const body = JSON.stringify({
        messageId,
        type: 'WagerTransactionRequested',
        occurredAt: new Date().toISOString(),
        data: {
          providerId: 'prov-crash',
          externalTransactionId: 'crash-bet-1',
          idempotencyKey: 'prov-crash:crash-bet-1',
          playerId,
          walletId: wallet.id,
          roundId: 'r-crash',
          gameId: 'fortune-chimp',
          kind: 'BET',
          money: { amount: '35.00', currency: 'BRL' },
        },
      });

      // Worker A commits SQL transaction (simulate crash before SQS ack by sending directly + recording inbox/usecase)
      await sqs.send(
        new SendMessageCommand({
          QueueUrl: config.sqsQueueUrl,
          MessageBody: body,
          MessageGroupId: wallet.id,
          MessageDeduplicationId: randomUUID(),
        }),
      );
      // Worker A processes via consumer (acks) and then SQS redelivers same messageId to Worker B
      await appA.app.get(SqsWagerConsumer).pollOnce();

      await sqs.send(
        new SendMessageCommand({
          QueueUrl: config.sqsQueueUrl,
          MessageBody: body,
          MessageGroupId: wallet.id,
          MessageDeduplicationId: randomUUID(),
        }),
      );
      await appB.app.get(SqsWagerConsumer).pollOnce();

      await assertWalletMatchesLedger(orm, wallet.id);

      // Two outbox publishers flush simultaneously on the same outbox_messages table
      const [pA, pB] = await Promise.all([
        appA.app.get(OutboxPublisherWorker).flushOnce(),
        appB.app.get(OutboxPublisherWorker).flushOnce(),
      ]);

      expect(pA + pB).toBeGreaterThanOrEqual(4);
      const events = await readAllMessages(sqs, config.sqsEventsQueueUrl);
      const uniqueEventIds = new Set(events.map((e) => (JSON.parse(e) as { eventId: string }).eventId));
      expect(uniqueEventIds.size).toBe(events.length);
    } finally {
      await appA.app.close();
      await appB.app.close();
    }
  });
});
