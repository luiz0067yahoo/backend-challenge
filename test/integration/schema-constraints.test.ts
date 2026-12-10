import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { MikroORM } from '@mikro-orm/core';
import { createTestOrm, resetDatabase } from './helpers';

describe('Schema Migrations and Database Constraints (Integration)', () => {
  let orm: MikroORM;

  beforeAll(async () => {
    orm = await createTestOrm();
  });

  beforeEach(async () => {
    await resetDatabase(orm);
  });

  afterAll(async () => {
    await orm.close(true);
  });

  it('supports reversible down and up migrations', async () => {
    const migrator = orm.getMigrator();
    await migrator.down();
    await migrator.up();
    const pending = await migrator.getPendingMigrations();
    expect(pending.length).toBe(0);
  });

  it('enforces unique wallet per player and currency and non-negative balance check', async () => {
    const conn = orm.em.getConnection();
    const playerId = randomUUID();

    await conn.execute(
      `INSERT INTO wallets (id, player_id, currency, balance, version) VALUES (?, ?, 'BRL', 100.00, 1)`,
      [randomUUID(), playerId],
    );

    await expect(
      conn.execute(
        `INSERT INTO wallets (id, player_id, currency, balance, version) VALUES (?, ?, 'BRL', 50.00, 1)`,
        [randomUUID(), playerId],
      ),
    ).rejects.toThrow();

    await expect(
      conn.execute(
        `INSERT INTO wallets (id, player_id, currency, balance, version) VALUES (?, ?, 'USD', -1.00, 1)`,
        [randomUUID(), playerId],
      ),
    ).rejects.toThrow();
  });

  it('forbids UPDATE and DELETE on wallet_ledger_entries via database trigger', async () => {
    const conn = orm.em.getConnection();
    const walletId = randomUUID();
    const txId = randomUUID();
    const entryId = randomUUID();

    await conn.execute(
      `INSERT INTO wallets (id, player_id, currency, balance, version) VALUES (?, ?, 'BRL', 50.00, 1)`,
      [walletId, randomUUID()],
    );
    await conn.execute(
      `INSERT INTO wager_transactions (id, provider_id, external_transaction_id, idempotency_key, payload_hash, wallet_id, player_id, round_id, game_id, kind, amount, currency, status)
       VALUES (?, 'prov', 'ext-1', 'prov:ext-1', ?, ?, 'p-1', 'r-1', 'g-1', 'WIN', 50.00, 'BRL', 'PROCESSED')`,
      [txId, 'a'.repeat(64), walletId],
    );
    await conn.execute(
      `INSERT INTO wallet_ledger_entries (id, wallet_id, transaction_id, direction, amount, currency, balance_before, balance_after)
       VALUES (?, ?, ?, 'CREDIT', 50.00, 'BRL', 0.00, 50.00)`,
      [entryId, walletId, txId],
    );

    await expect(
      conn.execute(`UPDATE wallet_ledger_entries SET amount = 99.00 WHERE id = ?`, [entryId]),
    ).rejects.toThrow(/append-only/);

    await expect(
      conn.execute(`DELETE FROM wallet_ledger_entries WHERE id = ?`, [entryId]),
    ).rejects.toThrow(/append-only/);
  });
});
