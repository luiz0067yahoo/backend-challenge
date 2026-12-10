import { FailureCode } from '../../../domain/errors';
import { InboxMessage } from '../../../domain/inbox-message';
import { Money } from '../../../domain/money';
import { OutboxMessage } from '../../../domain/outbox-message';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../../../domain/wager-transaction';
import { Wallet } from '../../../domain/wallet';
import { LedgerDirection, WalletLedgerEntry } from '../../../domain/wallet-ledger-entry';
import { InboxMessageRecord } from '../entities/inbox-message.schema';
import { OutboxMessageRecord } from '../entities/outbox-message.schema';
import { WagerTransactionRecord } from '../entities/wager-transaction.schema';
import { WalletLedgerEntryRecord } from '../entities/wallet-ledger-entry.schema';
import { WalletRecord } from '../entities/wallet.schema';

export function toWalletDomain(row: WalletRecord): Wallet {
  const currency = row.currency.trim();
  return Wallet.rehydrate({
    id: row.id,
    playerId: row.playerId,
    currency,
    balance: Money.from({ amount: row.balance, currency }),
    version: row.version,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  });
}

export function toWalletRecord(wallet: Wallet): WalletRecord {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    currency: wallet.currency,
    balance: wallet.balance.toAmountString(),
    version: wallet.version,
    createdAt: wallet.createdAt,
    updatedAt: wallet.updatedAt,
  };
}

export function toWagerTransactionDomain(row: WagerTransactionRecord): WagerTransaction {
  const currency = row.currency.trim();
  return WagerTransaction.rehydrate({
    id: row.id,
    providerId: row.providerId,
    externalTransactionId: row.externalTransactionId,
    idempotencyKey: row.idempotencyKey,
    payloadHash: row.payloadHash.trim(),
    walletId: row.walletId,
    playerId: row.playerId,
    roundId: row.roundId,
    gameId: row.gameId,
    kind: row.kind as WagerTransactionKind,
    money: Money.from({ amount: row.amount, currency }),
    referenceExternalTransactionId: row.referenceExternalTransactionId ?? undefined,
    createdAt: new Date(row.createdAt),
    status: row.status as WagerTransactionStatus,
    referenceTransactionId: row.referenceTransactionId ?? undefined,
    failureCode: (row.failureCode as FailureCode | null) ?? undefined,
    observedBalance:
      row.observedBalance !== null && row.observedBalance !== undefined
        ? Money.from({ amount: row.observedBalance, currency })
        : undefined,
    pendingAttempts: row.pendingAttempts,
    nextAttemptAt: row.nextAttemptAt ? new Date(row.nextAttemptAt) : undefined,
    firstPendingAt: row.firstPendingAt ? new Date(row.firstPendingAt) : undefined,
    processedAt: row.processedAt ? new Date(row.processedAt) : undefined,
  });
}

export function toWagerTransactionRecord(tx: WagerTransaction): WagerTransactionRecord {
  return {
    id: tx.id,
    providerId: tx.providerId,
    externalTransactionId: tx.externalTransactionId,
    idempotencyKey: tx.idempotencyKey,
    payloadHash: tx.payloadHash,
    walletId: tx.walletId,
    playerId: tx.playerId,
    roundId: tx.roundId,
    gameId: tx.gameId,
    kind: tx.kind,
    amount: tx.money.toAmountString(),
    currency: tx.money.currency,
    referenceExternalTransactionId: tx.referenceExternalTransactionId ?? null,
    referenceTransactionId: tx.referenceTransactionId ?? null,
    status: tx.status,
    failureCode: tx.failureCode ?? null,
    observedBalance: tx.observedBalance ? tx.observedBalance.toAmountString() : null,
    pendingAttempts: tx.pendingAttempts,
    nextAttemptAt: tx.nextAttemptAt ?? null,
    firstPendingAt: tx.firstPendingAt ?? null,
    createdAt: tx.createdAt,
    processedAt: tx.processedAt ?? null,
  };
}

export function toLedgerEntryRecord(entry: WalletLedgerEntry): WalletLedgerEntryRecord {
  return {
    id: entry.id,
    walletId: entry.walletId,
    transactionId: entry.transactionId,
    direction: entry.direction,
    amount: entry.money.toAmountString(),
    currency: entry.money.currency,
    balanceBefore: entry.balanceBefore.toAmountString(),
    balanceAfter: entry.balanceAfter.toAmountString(),
    createdAt: entry.createdAt,
  };
}

export function toLedgerEntryDomain(
  row: WalletLedgerEntryRecord & { seq?: string },
): WalletLedgerEntry {
  const currency = row.currency.trim();
  return WalletLedgerEntry.rehydrate({
    seq: row.seq,
    id: row.id,
    walletId: row.walletId,
    transactionId: row.transactionId,
    direction: row.direction as LedgerDirection,
    money: Money.from({ amount: row.amount, currency }),
    balanceBefore: Money.from({ amount: row.balanceBefore, currency }),
    balanceAfter: Money.from({ amount: row.balanceAfter, currency }),
    createdAt: new Date(row.createdAt),
  });
}

export function toInboxRecord(msg: InboxMessage): InboxMessageRecord {
  return {
    id: msg.id,
    messageId: msg.messageId,
    consumerName: msg.consumerName,
    payloadHash: msg.payloadHash,
    receivedAt: msg.receivedAt,
    processedAt: msg.processedAt ?? null,
  };
}

export function toInboxDomain(row: InboxMessageRecord): InboxMessage {
  return InboxMessage.rehydrate({
    id: row.id,
    messageId: row.messageId,
    consumerName: row.consumerName,
    payloadHash: row.payloadHash.trim(),
    receivedAt: new Date(row.receivedAt),
    processedAt: row.processedAt ? new Date(row.processedAt) : undefined,
  });
}

export function toOutboxRecord(msg: OutboxMessage): OutboxMessageRecord {
  return {
    id: msg.id,
    aggregateId: msg.aggregateId,
    eventType: msg.eventType,
    payload: { ...msg.payload },
    occurredAt: msg.occurredAt,
    attempts: msg.attempts,
    nextAttemptAt: msg.nextAttemptAt ?? null,
    publishedAt: msg.publishedAt ?? null,
  };
}

export function toOutboxDomain(row: OutboxMessageRecord): OutboxMessage {
  return OutboxMessage.rehydrate({
    id: row.id,
    aggregateId: row.aggregateId,
    eventType: row.eventType,
    payload: row.payload,
    occurredAt: new Date(row.occurredAt),
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt ? new Date(row.nextAttemptAt) : undefined,
    publishedAt: row.publishedAt ? new Date(row.publishedAt) : undefined,
  });
}
