import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/core';
import { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { SqsWagerConsumer } from '../../src/application/workers/sqs-wager-consumer';
import { AppConfig } from '../../src/config/env';
import {
  assertWalletMatchesLedger,
  createTestApp,
  ensureSqsQueues,
  purgeQueues,
  readAllMessages,
  resetDatabase,
} from './helpers';

describe('SQS Consumer, Persistent Inbox, and DLQ (Integration)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let orm: MikroORM;
  let sqs: SQSClient;
  let config: AppConfig;
  let consumer: SqsWagerConsumer;

  beforeAll(async () => {
    const ctx = await createTestApp({ workersEnabled: false, sqsPollWaitSeconds: 1 });
    app = ctx.app;
    baseUrl = ctx.baseUrl;
    orm = ctx.orm;
    sqs = ctx.sqs;
    config = ctx.config;
    consumer = app.get(SqsWagerConsumer);
    await ensureSqsQueues(sqs, config);
  });

  beforeEach(async () => {
    await resetDatabase(orm);
    await purgeQueues(sqs, config);
  });

  afterAll(async () => {
    await app.close();
  });

  it('processes SQS message, deduplicates redelivered messageId via inbox, and routes invalid payloads to DLQ', async () => {
    const playerId = randomUUID();
    const walletRes = await fetch(`${baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    const wallet = (await walletRes.json()) as { id: string };

    const msgPayload = {
      messageId: `msg-${randomUUID()}`,
      type: 'WagerTransactionRequested',
      occurredAt: new Date().toISOString(),
      data: {
        providerId: 'prov-sqs',
        externalTransactionId: 'sqs-tx-1',
        idempotencyKey: 'prov-sqs:sqs-tx-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '25.00', currency: 'BRL' },
      },
    };

    await sqs.send(
      new SendMessageCommand({
        QueueUrl: config.sqsQueueUrl,
        MessageBody: JSON.stringify(msgPayload),
        MessageGroupId: wallet.id,
        MessageDeduplicationId: randomUUID(),
      }),
    );

    const count1 = await consumer.pollOnce();
    expect(count1).toBe(1);

    // Simulate redelivery of the exact same messageId with a fresh SQS deduplication id
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: config.sqsQueueUrl,
        MessageBody: JSON.stringify(msgPayload),
        MessageGroupId: wallet.id,
        MessageDeduplicationId: randomUUID(),
      }),
    );

    const count2 = await consumer.pollOnce();
    expect(count2).toBe(1);

    const walletAfter = (await (await fetch(`${baseUrl}/wallets/${wallet.id}`)).json()) as {
      balance: { amount: string };
    };
    expect(walletAfter.balance.amount).toBe('75.00');
    await assertWalletMatchesLedger(orm, wallet.id);

    // Send malformed JSON -> should go to DLQ
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: config.sqsQueueUrl,
        MessageBody: '{not-valid-json',
        MessageGroupId: 'bad-group',
        MessageDeduplicationId: randomUUID(),
      }),
    );
    await consumer.pollOnce();

    const dlqBodies = await readAllMessages(sqs, config.sqsDlqUrl);
    expect(dlqBodies).toContain('{not-valid-json');
  });
});
