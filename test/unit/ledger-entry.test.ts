import { describe, expect, it } from 'bun:test';
import { InvalidLedgerEntryError } from '../../src/domain/errors';
import { Money } from '../../src/domain/money';
import { LedgerDirection, WalletLedgerEntry } from '../../src/domain/wallet-ledger-entry';

describe('WalletLedgerEntry', () => {
  it('validates balance arithmetic on creation', () => {
    const entry = WalletLedgerEntry.create({
      id: 'le-1',
      walletId: 'w-1',
      transactionId: 'tx-1',
      direction: LedgerDirection.Debit,
      money: Money.from({ amount: '25.00', currency: 'BRL' }),
      balanceBefore: Money.from({ amount: '100.00', currency: 'BRL' }),
      balanceAfter: Money.from({ amount: '75.00', currency: 'BRL' }),
    });

    expect(entry.isBalanced()).toBe(true);

    expect(() =>
      WalletLedgerEntry.create({
        id: 'le-2',
        walletId: 'w-1',
        transactionId: 'tx-2',
        direction: LedgerDirection.Debit,
        money: Money.from({ amount: '25.00', currency: 'BRL' }),
        balanceBefore: Money.from({ amount: '100.00', currency: 'BRL' }),
        balanceAfter: Money.from({ amount: '80.00', currency: 'BRL' }),
      }),
    ).toThrow(InvalidLedgerEntryError);
  });
});
