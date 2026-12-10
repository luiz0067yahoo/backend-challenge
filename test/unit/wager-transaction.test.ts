import { describe, expect, it } from 'bun:test';
import {
  FailureCode,
  InvalidTransactionStateError,
  ValidationDomainError,
} from '../../src/domain/errors';
import { Money } from '../../src/domain/money';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../../src/domain/wager-transaction';
import { LedgerDirection } from '../../src/domain/wallet-ledger-entry';

function makeTx(kind: WagerTransactionKind, ref?: string, amount = '10.00') {
  return WagerTransaction.create({
    id: `tx-${kind}`,
    providerId: 'provider-a',
    externalTransactionId: `ext-${kind}`,
    idempotencyKey: `provider-a:ext-${kind}`,
    payloadHash: 'a'.repeat(64),
    walletId: 'w-1',
    playerId: 'p-1',
    roundId: 'r-1',
    gameId: 'fortune-chimp',
    kind,
    money: Money.from({ amount, currency: 'BRL' }),
    referenceExternalTransactionId: ref,
  });
}

describe('WagerTransaction', () => {
  it('enforces creation rules per kind', () => {
    expect(() => makeTx(WagerTransactionKind.Opening)).toThrow(ValidationDomainError);
    expect(() => makeTx(WagerTransactionKind.Refund)).toThrow(ValidationDomainError);
    expect(() => makeTx(WagerTransactionKind.Rollback)).toThrow(ValidationDomainError);
    expect(() => makeTx(WagerTransactionKind.Bet, undefined, '0.00')).toThrow(ValidationDomainError);

    const loss = makeTx(WagerTransactionKind.Loss, undefined, '0.00');
    expect(loss.affectsBalance()).toBe(false);
    expect(loss.status).toBe(WagerTransactionStatus.Pending);
  });

  it('rejects transitions once terminal', () => {
    const bet = makeTx(WagerTransactionKind.Bet);
    const bal = Money.from({ amount: '90.00', currency: 'BRL' });
    bet.markProcessed(undefined, bal);

    expect(bet.isTerminal()).toBe(true);
    expect(() => bet.reject(FailureCode.INSUFFICIENT_BALANCE, bal)).toThrow(
      InvalidTransactionStateError,
    );
    expect(() => bet.markPendingReference(bal)).toThrow(InvalidTransactionStateError);
    expect(() => bet.fail(FailureCode.INTERNAL_ERROR)).toThrow(InvalidTransactionStateError);
  });

  it('computes ledger directions accurately for all kinds including rollback', () => {
    const bet = makeTx(WagerTransactionKind.Bet);
    const win = makeTx(WagerTransactionKind.Win);
    const refund = makeTx(WagerTransactionKind.Refund, 'ext-BET');
    const rollback = makeTx(WagerTransactionKind.Rollback, 'ext-BET');

    expect(bet.ledgerDirectionFor()).toBe(LedgerDirection.Debit);
    expect(win.ledgerDirectionFor()).toBe(LedgerDirection.Credit);
    expect(refund.ledgerDirectionFor(bet)).toBe(LedgerDirection.Credit);
    expect(rollback.ledgerDirectionFor(bet)).toBe(LedgerDirection.Credit);
    expect(rollback.ledgerDirectionFor(win)).toBe(LedgerDirection.Debit);
    expect(rollback.ledgerDirectionFor(refund)).toBe(LedgerDirection.Debit);
  });
});
