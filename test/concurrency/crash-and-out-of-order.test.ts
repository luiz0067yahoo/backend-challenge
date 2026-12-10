import { MikroORM } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { PendingReferenceWorker } from '../../src/application/workers/pending-reference.worker';
import { assertWalletMatchesLedger, createTestApp, resetDatabase } from '../integration/helpers';

describe('Out-of-Order Reference Resolution and Restart Consistency (Concurrency)', () => {
  let orm: MikroORM;

  beforeAll(async () => {
    const ctx = await createTestApp({ workersEnabled: false });
    orm = ctx.orm;
    await ctx.app.close();
  });

  beforeEach(async () => {
    await resetDatabase(orm);
  });

  afterAll(async () => {
    await orm.close(true);
  });

  it('resolves a REFUND delivered before its BET and verifies consistency after service restart', async () => {
    const firstBoot = await createTestApp({
      workersEnabled: false,
      pendingRefBaseDelayMs: 50,
    });

    let walletId: string;
    let refundTxId: string;

    try {
      const playerId = randomUUID();
      const wRes = await fetch(`${firstBoot.baseUrl}/wallets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          playerId,
          initialBalance: { amount: '100.00', currency: 'BRL' },
        }),
      });
      const wallet = (await wRes.json()) as { id: string };
      walletId = wallet.id;

      // 1. Deliver REFUND before BET arrives
      const refundRes = await fetch(`${firstBoot.baseUrl}/wagering/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'prov:refund-early' },
        body: JSON.stringify({
          providerId: 'prov',
          externalTransactionId: 'refund-early',
          playerId,
          walletId,
          roundId: 'round-ooo',
          gameId: 'fortune-chimp',
          kind: 'REFUND',
          money: { amount: '40.00', currency: 'BRL' },
          referenceExternalTransactionId: 'bet-late',
        }),
      });
      expect(refundRes.status).toBe(202);
      const refundBody = (await refundRes.json()) as { transactionId: string; status: string };
      expect(refundBody.status).toBe('PENDING_REFERENCE');
      refundTxId = refundBody.transactionId;

      // 2. Now BET arrives
      const betRes = await fetch(`${firstBoot.baseUrl}/wagering/transactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': 'prov:bet-late' },
        body: JSON.stringify({
          providerId: 'prov',
          externalTransactionId: 'bet-late',
          playerId,
          walletId,
          roundId: 'round-ooo',
          gameId: 'fortune-chimp',
          kind: 'BET',
          money: { amount: '40.00', currency: 'BRL' },
        }),
      });
      expect(betRes.status).toBe(201);
    } finally {
      await firstBoot.app.close();
    }

    // 3. Restart service and let PendingReferenceWorker resolve pending refund
    await Bun.sleep(80);
    const secondBoot = await createTestApp({
      workersEnabled: false,
      pendingRefBaseDelayMs: 50,
    });

    try {
      const resolved = await secondBoot.app.get(PendingReferenceWorker).tickOnce();
      expect(resolved).toBe(1);

      const txRes = await fetch(`${secondBoot.baseUrl}/wagering/transactions/${refundTxId}`);
      const txBody = (await txRes.json()) as { status: string };
      expect(txBody.status).toBe('PROCESSED');

      const reconRes = await fetch(`${secondBoot.baseUrl}/wallets/${walletId}/reconciliation`, {
        method: 'POST',
      });
      const recon = (await reconRes.json()) as {
        consistent: boolean;
        storedBalance: { amount: string };
      };
      expect(recon.consistent).toBe(true);
      expect(recon.storedBalance.amount).toBe('100.00');
      await assertWalletMatchesLedger(secondBoot.orm, walletId);
    } finally {
      await secondBoot.app.close();
    }
  });
});
