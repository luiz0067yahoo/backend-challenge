import { describe, expect, it } from 'bun:test';
import { FailureCode } from '../../src/domain/errors';
import { WagerTransactionPendingReference } from '../../src/domain/events/wager-transaction-pending-reference.event';
import { WagerTransactionProcessed } from '../../src/domain/events/wager-transaction-processed.event';
import { WagerTransactionRejected } from '../../src/domain/events/wager-transaction-rejected.event';
import { WalletBalanceChanged } from '../../src/domain/events/wallet-balance-changed.event';
import { InboxMessage } from '../../src/domain/inbox-message';
import { Money } from '../../src/domain/money';
import { OutboxMessage } from '../../src/domain/outbox-message';
import { WagerTransaction, WagerTransactionKind } from '../../src/domain/wager-transaction';
import { Wallet } from '../../src/domain/wallet';

describe('Inbox, Outbox, and IntegrationEvents', () => {
  it('serializes MoneyProps in IntegrationEvent payloads rather than Money instances', () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    const wallet = Wallet.open({
      id: 'w-1',
      playerId: 'p-1',
      initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
      createdAt: now,
    });
    const tx = WagerTransaction.create({
      id: 'tx-1',
      providerId: 'prov',
      externalTransactionId: 'ext-1',
      idempotencyKey: 'prov:ext-1',
      payloadHash: 'b'.repeat(64),
      walletId: wallet.id,
      playerId: wallet.playerId,
      roundId: 'round-1',
      gameId: 'slot-1',
      kind: WagerTransactionKind.Bet,
      money: Money.from({ amount: '20.00', currency: 'BRL' }),
      createdAt: now,
    });

    const entry = wallet.debit(tx.money, tx.id, 'le-1', now);
    tx.markProcessed(undefined, wallet.balance, now);

    const processedEvent = WagerTransactionProcessed.from(tx, {
      eventId: 'ev-1',
      correlationId: 'corr-1',
      occurredAt: now,
    });
    const balanceEvent = WalletBalanceChanged.from(wallet, entry, {
      eventId: 'ev-2',
      correlationId: 'corr-1',
      occurredAt: now,
    });

    const jsonProcessed = processedEvent.toJSON();
    expect(jsonProcessed.eventType).toBe('WagerTransactionProcessed');
    expect(jsonProcessed.version).toBe(1);
    expect(jsonProcessed.data.balance).toEqual({ amount: '80.00', currency: 'BRL' });
    expect(jsonProcessed.data.money).not.toBeInstanceOf(Money);

    const outbox = OutboxMessage.enqueue(balanceEvent);
    expect(outbox.isPending()).toBe(true);
    expect(outbox.isDue(now)).toBe(true);
    outbox.scheduleRetry(now, 1000, 10000);
    expect(outbox.attempts).toBe(1);
    expect(outbox.isDue(now)).toBe(false);
    expect(outbox.isDue(new Date(now.getTime() + 1000))).toBe(true);
    outbox.markPublished(now);
    expect(outbox.isPending()).toBe(false);
  });

  it('builds rejected and pending-reference events and tracks inbox state', () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    const txPending = WagerTransaction.create({
      id: 'tx-2',
      providerId: 'prov',
      externalTransactionId: 'ext-2',
      idempotencyKey: 'prov:ext-2',
      payloadHash: 'c'.repeat(64),
      walletId: 'w-1',
      playerId: 'p-1',
      roundId: 'round-1',
      gameId: 'slot-1',
      kind: WagerTransactionKind.Refund,
      money: Money.from({ amount: '20.00', currency: 'BRL' }),
      referenceExternalTransactionId: 'ext-1',
      createdAt: now,
    });

    txPending.markPendingReference(Money.from({ amount: '80.00', currency: 'BRL' }), now);
    const pendingEv = WagerTransactionPendingReference.from(txPending, {
      eventId: 'ev-3',
      correlationId: 'corr-2',
      occurredAt: now,
    });
    expect(pendingEv.eventType).toBe('WagerTransactionPendingReference');

    txPending.reject(
      FailureCode.REFERENCE_NOT_FOUND,
      Money.from({ amount: '80.00', currency: 'BRL' }),
      now,
    );
    const rejectedEv = WagerTransactionRejected.from(txPending, {
      eventId: 'ev-4',
      correlationId: 'corr-2',
      occurredAt: now,
    });
    expect(rejectedEv.toJSON().data.failureCode).toBe(FailureCode.REFERENCE_NOT_FOUND);

    const inbox = InboxMessage.receive({
      id: 'in-1',
      messageId: 'msg-1',
      consumerName: 'sqs-wager-consumer',
      payloadHash: 'd'.repeat(64),
      receivedAt: now,
    });
    expect(inbox.isProcessed()).toBe(false);
    inbox.markProcessed(now);
    expect(inbox.isProcessed()).toBe(true);
  });
});
