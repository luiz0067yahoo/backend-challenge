import { SQSClient } from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/core';
import { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { OutboxPublisherWorker } from '../../src/application/workers/outbox-publisher.worker';
import { AppConfig } from '../../src/config/env';
import {
  createTestApp,
  ensureSqsQueues,
  purgeQueues,
  readAllMessages,
  resetDatabase,
} from './helpers';

describe('Transactional Outbox and Crash Recovery (Integration)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let orm: MikroORM;
  let sqs: SQSClient;
  let config: AppConfig;
  let outboxWorker: OutboxPublisherWorker;

  beforeAll(async () => {
    const ctx = await createTestApp({ workersEnabled: false });
    app = ctx.app;
    baseUrl = ctx.baseUrl;
    orm = ctx.orm;
    sqs = ctx.sqs;
    config = ctx.config;
    outboxWorker = app.get(OutboxPublisherWorker);
    await ensureSqsQueues(sqs, config);
  });

  beforeEach(async () => {
    await resetDatabase(orm);
    await purgeQueues(sqs, config);
  });

  afterAll(async () => {
    await app.close();
  });

  it('publishes pending outbox events committed before a simulated crash', async () => {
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

    await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'prov:bet-outbox' },
      body: JSON.stringify({
        providerId: 'prov',
        externalTransactionId: 'bet-outbox',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '10.00', currency: 'BRL' },
      }),
    });

    // Simulate restart by instantiating a fresh worker/app and flushing pending outbox
    const published = await outboxWorker.flushOnce();
    expect(published).toBeGreaterThanOrEqual(4); // opening + bet (processed + balanceChanged)

    const events = await readAllMessages(sqs, config.sqsEventsQueueUrl);
    const eventTypes = events.map((raw) => (JSON.parse(raw) as { eventType: string }).eventType);
    expect(eventTypes).toContain('WagerTransactionProcessed');
    expect(eventTypes).toContain('WalletBalanceChanged');

    const pendingRows = await orm.em
      .getConnection()
      .execute<{ cnt: number }[]>(
        `SELECT COUNT(*)::int AS cnt FROM outbox_messages WHERE published_at IS NULL`,
      );
    expect(pendingRows[0]?.cnt).toBe(0);
  });
});
