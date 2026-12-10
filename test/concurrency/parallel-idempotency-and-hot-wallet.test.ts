import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { MikroORM } from '@mikro-orm/core';
import { INestApplication } from '@nestjs/common';
import { assertWalletMatchesLedger, createTestApp, resetDatabase } from '../integration/helpers';

describe('Parallel Idempotency, Hot Wallet, and Distinct Wallets (Concurrency)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let orm: MikroORM;

  beforeAll(async () => {
    const ctx = await createTestApp({ workersEnabled: false });
    app = ctx.app;
    baseUrl = ctx.baseUrl;
    orm = ctx.orm;
  });

  beforeEach(async () => {
    await resetDatabase(orm);
  });

  afterAll(async () => {
    await app.close();
  });

  it('processes the same bet sent 50 times in parallel with exactly one debit', async () => {
    const playerId = randomUUID();
    const wRes = await fetch(`${baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '500.00', currency: 'BRL' },
      }),
    });
    const wallet = (await wRes.json()) as { id: string };

    const body = JSON.stringify({
      providerId: 'prov-50',
      externalTransactionId: 'bet-parallel-50',
      playerId,
      walletId: wallet.id,
      roundId: 'round-50',
      gameId: 'fortune-chimp',
      kind: 'BET',
      money: { amount: '25.00', currency: 'BRL' },
    });

    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        fetch(`${baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': 'prov-50:bet-parallel-50',
          },
          body,
        }),
      ),
    );

    const payloads = await Promise.all(
      responses.map(async (r) => ({
        status: r.status,
        data: (await r.json()) as { transactionId: string; idempotentReplay: boolean; status: string },
      })),
    );

    expect(payloads.every((p) => p.status === 200 || p.status === 201)).toBe(true);
    const txIds = new Set(payloads.map((p) => p.data.transactionId));
    expect(txIds.size).toBe(1);
    expect(payloads.filter((p) => !p.data.idempotentReplay)).toHaveLength(1);
    expect(payloads.filter((p) => p.data.idempotentReplay)).toHaveLength(49);

    const wAfter = (await (await fetch(`${baseUrl}/wallets/${wallet.id}`)).json()) as {
      balance: { amount: string };
    };
    expect(wAfter.balance.amount).toBe('475.00');
    await assertWalletMatchesLedger(orm, wallet.id);
  });

  it('handles mandatory hot-wallet scenario: 100.00 BRL with two concurrent 80.00 BRL bets', async () => {
    const playerId = randomUUID();
    const wRes = await fetch(`${baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    const wallet = (await wRes.json()) as { id: string };

    const sendBet = (extId: string) =>
      fetch(`${baseUrl}/wagering/transactions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': `prov:${extId}`,
        },
        body: JSON.stringify({
          providerId: 'prov',
          externalTransactionId: extId,
          playerId,
          walletId: wallet.id,
          roundId: `round-${extId}`,
          gameId: 'fortune-chimp',
          kind: 'BET',
          money: { amount: '80.00', currency: 'BRL' },
        }),
      });

    const [r1, r2] = await Promise.all([sendBet('hot-1'), sendBet('hot-2')]);
    const statuses = [r1!.status, r2!.status].sort();
    expect(statuses).toEqual([201, 422]);

    const b1 = (await r1!.json()) as { status: string; failureCode?: string };
    const b2 = (await r2!.json()) as { status: string; failureCode?: string };
    const txStatuses = [b1.status, b2.status].sort();
    expect(txStatuses).toEqual(['PROCESSED', 'REJECTED']);

    const wAfter = (await (await fetch(`${baseUrl}/wallets/${wallet.id}`)).json()) as {
      balance: { amount: string };
    };
    expect(wAfter.balance.amount).toBe('20.00');

    const debits = await orm.em
      .getConnection()
      .execute<{ cnt: number }[]>(
        `SELECT COUNT(*)::int AS cnt FROM wallet_ledger_entries WHERE wallet_id = ? AND direction = 'DEBIT'`,
        [wallet.id],
      );
    expect(debits[0]?.cnt).toBe(1);
    await assertWalletMatchesLedger(orm, wallet.id);
  });

  it('processes distinct wallets concurrently without interference', async () => {
    const wallets = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const playerId = randomUUID();
        const res = await fetch(`${baseUrl}/wallets`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            playerId,
            initialBalance: { amount: '100.00', currency: 'BRL' },
          }),
        });
        const w = (await res.json()) as { id: string };
        return { walletId: w.id, playerId };
      }),
    );

    await Promise.all(
      wallets.map((w, i) =>
        fetch(`${baseUrl}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': `prov:distinct-${i}`,
          },
          body: JSON.stringify({
            providerId: 'prov',
            externalTransactionId: `distinct-${i}`,
            playerId: w.playerId,
            walletId: w.walletId,
            roundId: `r-${i}`,
            gameId: 'fortune-chimp',
            kind: 'BET',
            money: { amount: '15.00', currency: 'BRL' },
          }),
        }),
      ),
    );

    for (const w of wallets) {
      await assertWalletMatchesLedger(orm, w.walletId);
    }
  });
});
