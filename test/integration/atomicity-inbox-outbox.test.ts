import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { MikroORM } from '@mikro-orm/core';
import { INestApplication } from '@nestjs/common';
import { FailureCode } from '../../src/domain/errors';
import { assertWalletMatchesLedger, createTestApp, resetDatabase } from './helpers';

describe('Atomicity, Business Rules, Ledger, and Reconciliation (Integration)', () => {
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

  it('creates wallet with OPENING transaction, enforces business rules, and preserves original balance on replay', async () => {
    const playerId = randomUUID();
    const createRes = await fetch(`${baseUrl}/wallets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }),
    });
    expect(createRes.status).toBe(201);
    const wallet = (await createRes.json()) as { id: string; version: number };
    expect(wallet.version).toBe(1);

    const bet1 = await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'prov-a:bet-1',
      },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'bet-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '30.00', currency: 'BRL' },
      }),
    });
    expect(bet1.status).toBe(201);
    const bet1Body = (await bet1.json()) as {
      transactionId: string;
      status: string;
      balance: { amount: string };
      idempotentReplay: boolean;
    };
    expect(bet1Body.status).toBe('PROCESSED');
    expect(bet1Body.balance.amount).toBe('70.00');
    expect(bet1Body.idempotentReplay).toBe(false);

    // LOSS does not alter balance or create ledger entry
    const loss = await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'prov-a:loss-1',
      },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'loss-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'LOSS',
        money: { amount: '30.00', currency: 'BRL' },
      }),
    });
    expect(loss.status).toBe(201);

    // WIN increases balance
    const win = await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'prov-a:win-1',
      },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'win-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'WIN',
        money: { amount: '80.00', currency: 'BRL' },
        referenceExternalTransactionId: 'bet-1',
      }),
    });
    expect(win.status).toBe(201);

    // Replay bet-1 after balance moved to 150.00 -> still returns original observed balance 70.00
    const replayBet1 = await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'prov-a:bet-1',
      },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'bet-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '30.00', currency: 'BRL' },
      }),
    });
    expect(replayBet1.status).toBe(200);
    const replayBody = (await replayBet1.json()) as {
      balance: { amount: string };
      idempotentReplay: boolean;
    };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.balance.amount).toBe('70.00');

    // Conflict when Idempotency-Key reused with different payload
    const conflict = await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'prov-a:bet-1',
      },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'bet-1',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '35.00', currency: 'BRL' },
      }),
    });
    expect(conflict.status).toBe(409);

    // Drain balance to 10.00 then attempt ROLLBACK of WIN (80.00) -> distinct failureCode
    await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'prov-a:bet-2' },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'bet-2',
        playerId,
        walletId: wallet.id,
        roundId: 'round-2',
        gameId: 'fortune-chimp',
        kind: 'BET',
        money: { amount: '140.00', currency: 'BRL' },
      }),
    });

    const rollbackWin = await fetch(`${baseUrl}/wagering/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'prov-a:rb-win' },
      body: JSON.stringify({
        providerId: 'prov-a',
        externalTransactionId: 'rb-win',
        playerId,
        walletId: wallet.id,
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'ROLLBACK',
        money: { amount: '80.00', currency: 'BRL' },
        referenceExternalTransactionId: 'win-1',
      }),
    });
    expect(rollbackWin.status).toBe(422);
    const rbBody = (await rollbackWin.json()) as { failureCode: string };
    expect(rbBody.failureCode).toBe(FailureCode.REVERSAL_NEGATIVE_BALANCE);

    // Cursor pagination & reconciliation
    const page1Res = await fetch(`${baseUrl}/wallets/${wallet.id}/ledger?limit=2`);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      entries: unknown[];
      nextCursor: string | null;
    };
    expect(page1.entries).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2Res = await fetch(
      `${baseUrl}/wallets/${wallet.id}/ledger?limit=2&cursor=${page1.nextCursor}`,
    );
    const page2 = (await page2Res.json()) as { entries: unknown[] };
    expect(page2.entries).toHaveLength(2);

    const reconRes = await fetch(`${baseUrl}/wallets/${wallet.id}/reconciliation`, {
      method: 'POST',
    });
    const recon = (await reconRes.json()) as {
      consistent: boolean;
      checkedEntries: number;
      storedBalance: { amount: string };
    };
    expect(recon.consistent).toBe(true);
    expect(recon.checkedEntries).toBe(4);
    expect(recon.storedBalance.amount).toBe('10.00');

    await assertWalletMatchesLedger(orm, wallet.id);
  });
});
