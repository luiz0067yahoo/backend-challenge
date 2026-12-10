import { Connection } from '@mikro-orm/postgresql';
import { FailureCode, ValidationDomainError } from '../../domain/errors';
import { InboxMessage } from '../../domain/inbox-message';
import { Money } from '../../domain/money';
import { OutboxMessage } from '../../domain/outbox-message';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../../domain/wager-transaction';
import { Wallet } from '../../domain/wallet';
import { LedgerDirection, WalletLedgerEntry } from '../../domain/wallet-ledger-entry';

interface WalletSqlRow {
  id: string;
  player_id: string;
  currency: string;
  balance: string;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

interface WagerTxSqlRow {
  id: string;
  provider_id: string;
  external_transaction_id: string;
  idempotency_key: string;
  payload_hash: string;
  wallet_id: string;
  player_id: string;
  round_id: string;
  game_id: string;
  kind: string;
  amount: string;
  currency: string;
  reference_external_transaction_id: string | null;
  reference_transaction_id: string | null;
  status: string;
  failure_code: string | null;
  observed_balance: string | null;
  pending_attempts: number;
  next_attempt_at: Date | string | null;
  first_pending_at: Date | string | null;
  created_at: Date | string;
  processed_at: Date | string | null;
}

interface LedgerSqlRow {
  seq: string;
  id: string;
  wallet_id: string;
  transaction_id: string;
  direction: string;
  amount: string;
  currency: string;
  balance_before: string;
  balance_after: string;
  created_at: Date | string;
}

interface InboxSqlRow {
  id: string;
  message_id: string;
  consumer_name: string;
  payload_hash: string;
  received_at: Date | string;
  processed_at: Date | string | null;
}

interface OutboxSqlRow {
  id: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  occurred_at: Date | string;
  attempts: number;
  next_attempt_at: Date | string | null;
  published_at: Date | string | null;
}

export function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.code === 'string') return e.code;
  if (e.cause && typeof e.cause === 'object' && typeof (e.cause as Record<string, unknown>).code === 'string') {
    return (e.cause as Record<string, unknown>).code as string;
  }
  if (
    e.driverException &&
    typeof e.driverException === 'object' &&
    typeof (e.driverException as Record<string, unknown>).code === 'string'
  ) {
    return (e.driverException as Record<string, unknown>).code as string;
  }
  return undefined;
}

export function getPgConstraintName(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as Record<string, unknown>;
  if (typeof e.constraint === 'string') return e.constraint;
  if (e.cause && typeof e.cause === 'object' && typeof (e.cause as Record<string, unknown>).constraint === 'string') {
    return (e.cause as Record<string, unknown>).constraint as string;
  }
  if (
    e.driverException &&
    typeof e.driverException === 'object' &&
    typeof (e.driverException as Record<string, unknown>).constraint === 'string'
  ) {
    return (e.driverException as Record<string, unknown>).constraint as string;
  }
  return undefined;
}

export function decodeCursor(cursor: string): string {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as { seq?: string };
    if (!parsed.seq || !/^\d+$/.test(parsed.seq)) {
      throw new Error('invalid seq');
    }
    return parsed.seq;
  } catch {
    throw new ValidationDomainError('Invalid pagination cursor');
  }
}

export function encodeCursor(seq: string): string {
  return Buffer.from(JSON.stringify({ seq }), 'utf8').toString('base64url');
}

export class WageringRepository {
  static mapWallet(row: WalletSqlRow): Wallet {
    const currency = row.currency.trim();
    return Wallet.rehydrate({
      id: row.id,
      playerId: row.player_id,
      currency,
      balance: Money.from({ amount: row.balance, currency }),
      version: Number(row.version),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    });
  }

  static mapTransaction(row: WagerTxSqlRow): WagerTransaction {
    const currency = row.currency.trim();
    return WagerTransaction.rehydrate({
      id: row.id,
      providerId: row.provider_id,
      externalTransactionId: row.external_transaction_id,
      idempotencyKey: row.idempotency_key,
      payloadHash: row.payload_hash.trim(),
      walletId: row.wallet_id,
      playerId: row.player_id,
      roundId: row.round_id,
      gameId: row.game_id,
      kind: row.kind as WagerTransactionKind,
      money: Money.from({ amount: row.amount, currency }),
      referenceExternalTransactionId: row.reference_external_transaction_id ?? undefined,
      createdAt: new Date(row.created_at),
      status: row.status as WagerTransactionStatus,
      referenceTransactionId: row.reference_transaction_id ?? undefined,
      failureCode: (row.failure_code as FailureCode | null) ?? undefined,
      observedBalance:
        row.observed_balance !== null ? Money.from({ amount: row.observed_balance, currency }) : undefined,
      pendingAttempts: Number(row.pending_attempts),
      nextAttemptAt: row.next_attempt_at ? new Date(row.next_attempt_at) : undefined,
      firstPendingAt: row.first_pending_at ? new Date(row.first_pending_at) : undefined,
      processedAt: row.processed_at ? new Date(row.processed_at) : undefined,
    });
  }

  static mapLedgerEntry(row: LedgerSqlRow): WalletLedgerEntry {
    const currency = row.currency.trim();
    return WalletLedgerEntry.rehydrate({
      seq: row.seq,
      id: row.id,
      walletId: row.wallet_id,
      transactionId: row.transaction_id,
      direction: row.direction as LedgerDirection,
      money: Money.from({ amount: row.amount, currency }),
      balanceBefore: Money.from({ amount: row.balance_before, currency }),
      balanceAfter: Money.from({ amount: row.balance_after, currency }),
      createdAt: new Date(row.created_at),
    });
  }

  static async insertWallet(conn: Connection, wallet: Wallet): Promise<void> {
    await conn.execute(
      `INSERT INTO wallets (id, player_id, currency, balance, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        wallet.id,
        wallet.playerId,
        wallet.currency,
        wallet.balance.toAmountString(),
        wallet.version,
        wallet.createdAt,
        wallet.updatedAt,
      ],
    );
  }

  static async findWalletById(conn: Connection, walletId: string): Promise<Wallet | null> {
    const rows = await conn.execute<WalletSqlRow[]>(
      `SELECT id, player_id, currency, balance::text AS balance, version, created_at, updated_at
       FROM wallets WHERE id = ?`,
      [walletId],
    );
    return rows[0] ? WageringRepository.mapWallet(rows[0]) : null;
  }

  static async lockWalletById(conn: Connection, walletId: string): Promise<Wallet | null> {
    const rows = await conn.execute<WalletSqlRow[]>(
      `SELECT id, player_id, currency, balance::text AS balance, version, created_at, updated_at
       FROM wallets WHERE id = ? FOR UPDATE`,
      [walletId],
    );
    return rows[0] ? WageringRepository.mapWallet(rows[0]) : null;
  }

  static async updateWallet(conn: Connection, wallet: Wallet, expectedVersion: number): Promise<boolean> {
    const res = await conn.execute(
      `UPDATE wallets
       SET balance = ?, version = ?, updated_at = ?
       WHERE id = ? AND version = ?`,
      [wallet.balance.toAmountString(), wallet.version, wallet.updatedAt, wallet.id, expectedVersion],
    );
    return (res.affectedRows ?? 0) === 1;
  }

  static async findTransactionByIdempotencyKey(
    conn: Connection,
    idempotencyKey: string,
  ): Promise<WagerTransaction | null> {
    const rows = await conn.execute<WagerTxSqlRow[]>(
      `SELECT id, provider_id, external_transaction_id, idempotency_key, payload_hash,
              wallet_id, player_id, round_id, game_id, kind, amount::text AS amount, currency,
              reference_external_transaction_id, reference_transaction_id, status, failure_code,
              observed_balance::text AS observed_balance, pending_attempts, next_attempt_at,
              first_pending_at, created_at, processed_at
       FROM wager_transactions
       WHERE idempotency_key = ?`,
      [idempotencyKey],
    );
    return rows[0] ? WageringRepository.mapTransaction(rows[0]) : null;
  }

  static async findTransactionByProviderExt(
    conn: Connection,
    providerId: string,
    externalTransactionId: string,
  ): Promise<WagerTransaction | null> {
    const rows = await conn.execute<WagerTxSqlRow[]>(
      `SELECT id, provider_id, external_transaction_id, idempotency_key, payload_hash,
              wallet_id, player_id, round_id, game_id, kind, amount::text AS amount, currency,
              reference_external_transaction_id, reference_transaction_id, status, failure_code,
              observed_balance::text AS observed_balance, pending_attempts, next_attempt_at,
              first_pending_at, created_at, processed_at
       FROM wager_transactions
       WHERE provider_id = ? AND external_transaction_id = ?`,
      [providerId, externalTransactionId],
    );
    return rows[0] ? WageringRepository.mapTransaction(rows[0]) : null;
  }

  static async findTransactionById(
    conn: Connection,
    transactionId: string,
  ): Promise<WagerTransaction | null> {
    const rows = await conn.execute<WagerTxSqlRow[]>(
      `SELECT id, provider_id, external_transaction_id, idempotency_key, payload_hash,
              wallet_id, player_id, round_id, game_id, kind, amount::text AS amount, currency,
              reference_external_transaction_id, reference_transaction_id, status, failure_code,
              observed_balance::text AS observed_balance, pending_attempts, next_attempt_at,
              first_pending_at, created_at, processed_at
       FROM wager_transactions
       WHERE id = ?`,
      [transactionId],
    );
    return rows[0] ? WageringRepository.mapTransaction(rows[0]) : null;
  }

  static async lockTransactionById(
    conn: Connection,
    transactionId: string,
  ): Promise<WagerTransaction | null> {
    const rows = await conn.execute<WagerTxSqlRow[]>(
      `SELECT id, provider_id, external_transaction_id, idempotency_key, payload_hash,
              wallet_id, player_id, round_id, game_id, kind, amount::text AS amount, currency,
              reference_external_transaction_id, reference_transaction_id, status, failure_code,
              observed_balance::text AS observed_balance, pending_attempts, next_attempt_at,
              first_pending_at, created_at, processed_at
       FROM wager_transactions
       WHERE id = ? FOR UPDATE`,
      [transactionId],
    );
    return rows[0] ? WageringRepository.mapTransaction(rows[0]) : null;
  }

  static async hasProcessedReversal(
    conn: Connection,
    referenceTransactionId: string,
    kind: WagerTransactionKind,
  ): Promise<boolean> {
    const rows = await conn.execute<{ id: string }[]>(
      `SELECT id
       FROM wager_transactions
       WHERE reference_transaction_id = ? AND kind = ? AND status = 'PROCESSED'
       LIMIT 1`,
      [referenceTransactionId, kind],
    );
    return rows.length > 0;
  }

  static async insertTransaction(conn: Connection, tx: WagerTransaction): Promise<void> {
    await conn.execute(
      `INSERT INTO wager_transactions (
        id, provider_id, external_transaction_id, idempotency_key, payload_hash,
        wallet_id, player_id, round_id, game_id, kind, amount, currency,
        reference_external_transaction_id, reference_transaction_id, status, failure_code,
        observed_balance, pending_attempts, next_attempt_at, first_pending_at,
        created_at, processed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        tx.id,
        tx.providerId,
        tx.externalTransactionId,
        tx.idempotencyKey,
        tx.payloadHash,
        tx.walletId,
        tx.playerId,
        tx.roundId,
        tx.gameId,
        tx.kind,
        tx.money.toAmountString(),
        tx.money.currency,
        tx.referenceExternalTransactionId ?? null,
        tx.referenceTransactionId ?? null,
        tx.status,
        tx.failureCode ?? null,
        tx.observedBalance ? tx.observedBalance.toAmountString() : null,
        tx.pendingAttempts,
        tx.nextAttemptAt ?? null,
        tx.firstPendingAt ?? null,
        tx.createdAt,
        tx.processedAt ?? null,
      ],
    );
  }

  static async updateTransaction(conn: Connection, tx: WagerTransaction): Promise<void> {
    await conn.execute(
      `UPDATE wager_transactions
       SET reference_transaction_id = ?,
           status = ?,
           failure_code = ?,
           observed_balance = ?,
           pending_attempts = ?,
           next_attempt_at = ?,
           first_pending_at = ?,
           processed_at = ?
       WHERE id = ?`,
      [
        tx.referenceTransactionId ?? null,
        tx.status,
        tx.failureCode ?? null,
        tx.observedBalance ? tx.observedBalance.toAmountString() : null,
        tx.pendingAttempts,
        tx.nextAttemptAt ?? null,
        tx.firstPendingAt ?? null,
        tx.processedAt ?? null,
        tx.id,
      ],
    );
  }

  static async insertLedgerEntry(conn: Connection, entry: WalletLedgerEntry): Promise<void> {
    await conn.execute(
      `INSERT INTO wallet_ledger_entries (
        id, wallet_id, transaction_id, direction, amount, currency,
        balance_before, balance_after, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.id,
        entry.walletId,
        entry.transactionId,
        entry.direction,
        entry.money.toAmountString(),
        entry.money.currency,
        entry.balanceBefore.toAmountString(),
        entry.balanceAfter.toAmountString(),
        entry.createdAt,
      ],
    );
  }

  static async getLedgerPage(
    conn: Connection,
    walletId: string,
    limit: number,
    cursor?: string,
  ): Promise<{ entries: WalletLedgerEntry[]; nextCursor: string | null }> {
    const seqCursor = cursor ? decodeCursor(cursor) : null;
    const rows = seqCursor
      ? await conn.execute<LedgerSqlRow[]>(
          `SELECT seq::text AS seq, id, wallet_id, transaction_id, direction,
                  amount::text AS amount, currency,
                  balance_before::text AS balance_before, balance_after::text AS balance_after,
                  created_at
           FROM wallet_ledger_entries
           WHERE wallet_id = ? AND seq < ?
           ORDER BY seq DESC
           LIMIT ?`,
          [walletId, seqCursor, limit + 1],
        )
      : await conn.execute<LedgerSqlRow[]>(
          `SELECT seq::text AS seq, id, wallet_id, transaction_id, direction,
                  amount::text AS amount, currency,
                  balance_before::text AS balance_before, balance_after::text AS balance_after,
                  created_at
           FROM wallet_ledger_entries
           WHERE wallet_id = ?
           ORDER BY seq DESC
           LIMIT ?`,
          [walletId, limit + 1],
        );

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow ? encodeCursor(lastRow.seq) : null;

    return {
      entries: pageRows.map(WageringRepository.mapLedgerEntry),
      nextCursor,
    };
  }

  static async computeLedgerSum(
    conn: Connection,
    walletId: string,
    currency: string,
  ): Promise<{ calculatedBalance: Money; checkedEntries: number }> {
    const rows = await conn.execute<{ cnt: number; net: string }[]>(
      `SELECT COUNT(*)::int AS cnt,
              COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE -amount END), 0)::text AS net
       FROM wallet_ledger_entries
       WHERE wallet_id = ?`,
      [walletId],
    );
    const row = rows[0] ?? { cnt: 0, net: '0.00' };
    return {
      calculatedBalance: Money.fromSigned({ amount: row.net, currency }),
      checkedEntries: Number(row.cnt),
    };
  }

  static async findInboxMessage(
    conn: Connection,
    consumerName: string,
    messageId: string,
  ): Promise<InboxMessage | null> {
    const rows = await conn.execute<InboxSqlRow[]>(
      `SELECT id, message_id, consumer_name, payload_hash, received_at, processed_at
       FROM inbox_messages
       WHERE consumer_name = ? AND message_id = ?
       FOR UPDATE`,
      [consumerName, messageId],
    );
    if (!rows[0]) return null;
    const r = rows[0];
    return InboxMessage.rehydrate({
      id: r.id,
      messageId: r.message_id,
      consumerName: r.consumer_name,
      payloadHash: r.payload_hash.trim(),
      receivedAt: new Date(r.received_at),
      processedAt: r.processed_at ? new Date(r.processed_at) : undefined,
    });
  }

  static async insertInboxMessage(conn: Connection, msg: InboxMessage): Promise<void> {
    await conn.execute(
      `INSERT INTO inbox_messages (id, message_id, consumer_name, payload_hash, received_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        msg.id,
        msg.messageId,
        msg.consumerName,
        msg.payloadHash,
        msg.receivedAt,
        msg.processedAt ?? null,
      ],
    );
  }

  static async insertOutboxMessages(conn: Connection, messages: OutboxMessage[]): Promise<void> {
    for (const msg of messages) {
      await conn.execute(
        `INSERT INTO outbox_messages (id, aggregate_id, event_type, payload, occurred_at, attempts, next_attempt_at, published_at)
         VALUES (?, ?, ?, ?::jsonb, ?, ?, ?, ?)`,
        [
          msg.id,
          msg.aggregateId,
          msg.eventType,
          JSON.stringify(msg.payload),
          msg.occurredAt,
          msg.attempts,
          msg.nextAttemptAt ?? null,
          msg.publishedAt ?? null,
        ],
      );
    }
  }

  static async claimDueOutboxBatch(conn: Connection, batchSize: number): Promise<OutboxMessage[]> {
    const rows = await conn.execute<OutboxSqlRow[]>(
      `SELECT id, aggregate_id, event_type, payload, occurred_at, attempts, next_attempt_at, published_at
       FROM outbox_messages
       WHERE published_at IS NULL
         AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
       ORDER BY occurred_at ASC
       LIMIT ?
       FOR UPDATE SKIP LOCKED`,
      [batchSize],
    );
    return rows.map((r: OutboxSqlRow) =>
      OutboxMessage.rehydrate({
        id: r.id,
        aggregateId: r.aggregate_id,
        eventType: r.event_type,
        payload: r.payload,
        occurredAt: new Date(r.occurred_at),
        attempts: Number(r.attempts),
        nextAttemptAt: r.next_attempt_at ? new Date(r.next_attempt_at) : undefined,
        publishedAt: r.published_at ? new Date(r.published_at) : undefined,
      }),
    );
  }

  static async updateOutboxMessage(conn: Connection, msg: OutboxMessage): Promise<void> {
    await conn.execute(
      `UPDATE outbox_messages
       SET attempts = ?, next_attempt_at = ?, published_at = ?
       WHERE id = ?`,
      [msg.attempts, msg.nextAttemptAt ?? null, msg.publishedAt ?? null, msg.id],
    );
  }

  static async getOutboxLagStats(
    conn: Connection,
  ): Promise<{ pendingCount: number; oldestAgeSeconds: number }> {
    const rows = await conn.execute<{ cnt: number; age_sec: string }[]>(
      `SELECT COUNT(*)::int AS cnt,
              COALESCE(EXTRACT(EPOCH FROM (NOW() - MIN(occurred_at))), 0)::text AS age_sec
       FROM outbox_messages
       WHERE published_at IS NULL`,
    );
    const row = rows[0];
    return {
      pendingCount: row ? Number(row.cnt) : 0,
      oldestAgeSeconds: row ? Math.max(0, Number.parseFloat(row.age_sec)) : 0,
    };
  }

  static async findDuePendingReferences(
    conn: Connection,
    limit: number,
  ): Promise<{ id: string; walletId: string }[]> {
    const rows = await conn.execute<{ id: string; wallet_id: string }[]>(
      `SELECT id, wallet_id
       FROM wager_transactions
       WHERE status = 'PENDING_REFERENCE'
         AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
       ORDER BY next_attempt_at ASC NULLS FIRST
       LIMIT ?`,
      [limit],
    );
    return rows.map((r: { id: string; wallet_id: string }) => ({ id: r.id, walletId: r.wallet_id }));
  }
}
