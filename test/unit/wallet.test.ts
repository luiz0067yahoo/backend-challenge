import { describe, expect, it } from 'bun:test';
import { CurrencyMismatchError, InsufficientBalanceError } from '../../src/domain/errors';
import { Money } from '../../src/domain/money';
import { Wallet } from '../../src/domain/wallet';
import { LedgerDirection } from '../../src/domain/wallet-ledger-entry';

describe('Wallet', () => {
  it('opens with version 1 and tracks balance/version on debit and credit', () => {
    const wallet = Wallet.open({
      id: 'w-1',
      playerId: 'p-1',
      initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
    });

    expect(wallet.version).toBe(1);
    expect(wallet.balance.toAmountString()).toBe('100.00');

    const debitEntry = wallet.debit(
      Money.from({ amount: '40.00', currency: 'BRL' }),
      'tx-1',
      'le-1',
    );
    expect(wallet.version).toBe(2);
    expect(wallet.balance.toAmountString()).toBe('60.00');
    expect(debitEntry.direction).toBe(LedgerDirection.Debit);
    expect(debitEntry.balanceBefore.toAmountString()).toBe('100.00');
    expect(debitEntry.balanceAfter.toAmountString()).toBe('60.00');

    const creditEntry = wallet.credit(
      Money.from({ amount: '15.25', currency: 'BRL' }),
      'tx-2',
      'le-2',
    );
    expect(wallet.version).toBe(3);
    expect(wallet.balance.toAmountString()).toBe('75.25');
    expect(creditEntry.direction).toBe(LedgerDirection.Credit);
    expect(creditEntry.balanceAfter.toAmountString()).toBe('75.25');
  });

  it('prevents negative balance and currency mismatch', () => {
    const wallet = Wallet.open({
      id: 'w-1',
      playerId: 'p-1',
      initialBalance: Money.from({ amount: '50.00', currency: 'BRL' }),
    });

    expect(() =>
      wallet.debit(Money.from({ amount: '50.01', currency: 'BRL' }), 'tx-1', 'le-1'),
    ).toThrow(InsufficientBalanceError);
    expect(wallet.version).toBe(1);
    expect(wallet.balance.toAmountString()).toBe('50.00');

    expect(() =>
      wallet.credit(Money.from({ amount: '10.00', currency: 'USD' }), 'tx-2', 'le-2'),
    ).toThrow(CurrencyMismatchError);
  });
});
