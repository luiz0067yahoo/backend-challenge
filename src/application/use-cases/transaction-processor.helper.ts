import { randomUUID } from 'node:crypto';
import { Connection } from '@mikro-orm/postgresql';
import { AppConfig } from '../../config/env';
import { FailureCode, InsufficientBalanceError } from '../../domain/errors';
import { EventContext } from '../../domain/events/integration-event';
import { WagerTransactionPendingReference } from '../../domain/events/wager-transaction-pending-reference.event';
import { WagerTransactionProcessed } from '../../domain/events/wager-transaction-processed.event';
import { WagerTransactionRejected } from '../../domain/events/wager-transaction-rejected.event';
import { WalletBalanceChanged } from '../../domain/events/wallet-balance-changed.event';
import { OutboxMessage } from '../../domain/outbox-message';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../../domain/wager-transaction';
import { Wallet } from '../../domain/wallet';
import { LedgerDirection, WalletLedgerEntry } from '../../domain/wallet-ledger-entry';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';

export interface EvaluationOutcome {
  ledgerEntry?: WalletLedgerEntry;
  walletChanged: boolean;
  outboxMessages: OutboxMessage[];
}

export async function evaluateWagerTransaction(
  conn: Connection,
  wallet: Wallet,
  tx: WagerTransaction,
  now: Date,
  correlationId: string,
  causationId: string | undefined,
  config: AppConfig,
): Promise<EvaluationOutcome> {
  const outboxMessages: OutboxMessage[] = [];
  const ctx: EventContext = {
    eventId: randomUUID(),
    correlationId,
    causationId,
    occurredAt: now,
  };

  if (tx.playerId !== wallet.playerId) {
    tx.reject(FailureCode.PLAYER_MISMATCH, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
    return { walletChanged: false, outboxMessages };
  }

  if (tx.money.currency !== wallet.currency) {
    tx.reject(FailureCode.CURRENCY_MISMATCH, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
    return { walletChanged: false, outboxMessages };
  }

  if (tx.kind === WagerTransactionKind.Bet) {
    try {
      const entry = wallet.debit(tx.money, tx.id, randomUUID(), now);
      tx.markProcessed(undefined, wallet.balance, now);
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionProcessed.from(tx, ctx)));
      outboxMessages.push(
        OutboxMessage.enqueue(
          WalletBalanceChanged.from(wallet, entry, { ...ctx, eventId: randomUUID() }),
        ),
      );
      return { ledgerEntry: entry, walletChanged: true, outboxMessages };
    } catch (err) {
      if (err instanceof InsufficientBalanceError) {
        tx.reject(FailureCode.INSUFFICIENT_BALANCE, wallet.balance, now);
        outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
        return { walletChanged: false, outboxMessages };
      }
      throw err;
    }
  }

  let referenceTx: WagerTransaction | null = null;
  if (tx.referenceExternalTransactionId) {
    referenceTx = await WageringRepository.findTransactionByProviderExt(
      conn,
      tx.providerId,
      tx.referenceExternalTransactionId,
    );

    if (
      !referenceTx ||
      referenceTx.status === WagerTransactionStatus.Pending ||
      referenceTx.status === WagerTransactionStatus.PendingReference
    ) {
      tx.markPendingReference(
        wallet.balance,
        now,
        config.pendingRefBaseDelayMs,
        config.pendingRefMaxDelayMs,
      );
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionPendingReference.from(tx, ctx)));
      return { walletChanged: false, outboxMessages };
    }

    if (referenceTx.status !== WagerTransactionStatus.Processed) {
      tx.reject(FailureCode.REFERENCE_NOT_PROCESSED, wallet.balance, now);
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
      return { walletChanged: false, outboxMessages };
    }

    if (
      referenceTx.playerId !== tx.playerId ||
      referenceTx.walletId !== tx.walletId ||
      referenceTx.money.currency !== tx.money.currency ||
      referenceTx.roundId !== tx.roundId
    ) {
      tx.reject(FailureCode.REFERENCE_MISMATCH, wallet.balance, now);
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
      return { walletChanged: false, outboxMessages };
    }
  }

  if (tx.kind === WagerTransactionKind.Loss) {
    tx.markProcessed(referenceTx?.id, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionProcessed.from(tx, ctx)));
    return { walletChanged: false, outboxMessages };
  }

  if (tx.kind === WagerTransactionKind.Win) {
    const entry = wallet.credit(tx.money, tx.id, randomUUID(), now);
    tx.markProcessed(referenceTx?.id, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionProcessed.from(tx, ctx)));
    outboxMessages.push(
      OutboxMessage.enqueue(
        WalletBalanceChanged.from(wallet, entry, { ...ctx, eventId: randomUUID() }),
      ),
    );
    return { ledgerEntry: entry, walletChanged: true, outboxMessages };
  }

  // REFUND and ROLLBACK always require a resolved reference
  if (!referenceTx) {
    tx.reject(FailureCode.REFERENCE_NOT_FOUND, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
    return { walletChanged: false, outboxMessages };
  }

  if (tx.kind === WagerTransactionKind.Refund) {
    if (referenceTx.kind !== WagerTransactionKind.Bet) {
      tx.reject(FailureCode.INVALID_REFERENCE_KIND, wallet.balance, now);
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
      return { walletChanged: false, outboxMessages };
    }
  } else if (tx.kind === WagerTransactionKind.Rollback) {
    if (
      referenceTx.kind !== WagerTransactionKind.Bet &&
      referenceTx.kind !== WagerTransactionKind.Win &&
      referenceTx.kind !== WagerTransactionKind.Refund
    ) {
      tx.reject(FailureCode.INVALID_REFERENCE_KIND, wallet.balance, now);
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
      return { walletChanged: false, outboxMessages };
    }
  }

  if (!referenceTx.money.equals(tx.money)) {
    tx.reject(FailureCode.REFERENCE_AMOUNT_MISMATCH, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
    return { walletChanged: false, outboxMessages };
  }

  const alreadyReversed = await WageringRepository.hasProcessedReversal(conn, referenceTx.id, tx.kind);
  if (alreadyReversed) {
    tx.reject(FailureCode.ALREADY_REVERSED, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
    return { walletChanged: false, outboxMessages };
  }

  const direction = tx.ledgerDirectionFor(referenceTx);
  if (direction === LedgerDirection.Credit) {
    const entry = wallet.credit(tx.money, tx.id, randomUUID(), now);
    tx.markProcessed(referenceTx.id, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionProcessed.from(tx, ctx)));
    outboxMessages.push(
      OutboxMessage.enqueue(
        WalletBalanceChanged.from(wallet, entry, { ...ctx, eventId: randomUUID() }),
      ),
    );
    return { ledgerEntry: entry, walletChanged: true, outboxMessages };
  }

  try {
    const entry = wallet.debit(tx.money, tx.id, randomUUID(), now);
    tx.markProcessed(referenceTx.id, wallet.balance, now);
    outboxMessages.push(OutboxMessage.enqueue(WagerTransactionProcessed.from(tx, ctx)));
    outboxMessages.push(
      OutboxMessage.enqueue(
        WalletBalanceChanged.from(wallet, entry, { ...ctx, eventId: randomUUID() }),
      ),
    );
    return { ledgerEntry: entry, walletChanged: true, outboxMessages };
  } catch (err) {
    if (err instanceof InsufficientBalanceError) {
      tx.reject(FailureCode.REVERSAL_NEGATIVE_BALANCE, wallet.balance, now);
      outboxMessages.push(OutboxMessage.enqueue(WagerTransactionRejected.from(tx, ctx)));
      return { walletChanged: false, outboxMessages };
    }
    throw err;
  }
}
