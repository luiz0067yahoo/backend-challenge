import { describe, expect, it } from 'bun:test';
import { CurrencyMismatchError, InvalidMoneyError } from '../../src/domain/errors';
import { Money } from '../../src/domain/money';

describe('Money', () => {
  it('normalizes decimal strings to fixed 2 decimal places', () => {
    expect(Money.from({ amount: '25', currency: 'BRL' }).toJSON()).toEqual({
      amount: '25.00',
      currency: 'BRL',
    });
    expect(Money.from({ amount: '25.5', currency: 'BRL' }).toJSON()).toEqual({
      amount: '25.50',
      currency: 'BRL',
    });
    expect(Money.from({ amount: '0.01', currency: 'USD' }).toString()).toBe('0.01 USD');
  });

  it('remains immutable across arithmetic operations', () => {
    const a = Money.from({ amount: '100.00', currency: 'BRL' });
    const b = Money.from({ amount: '25.35', currency: 'BRL' });

    const sum = a.add(b);
    const diff = a.subtract(b);
    const neg = b.negate();

    expect(a.toAmountString()).toBe('100.00');
    expect(sum.toAmountString()).toBe('125.35');
    expect(diff.toAmountString()).toBe('74.65');
    expect(neg.toAmountString()).toBe('-25.35');
    expect(neg.isNegative()).toBe(true);
    expect(Money.zero('BRL').isZero()).toBe(true);
  });

  it('rejects invalid amounts and currencies', () => {
    const badAmounts = ['', ' ', 'NaN', 'Infinity', '1e5', '10.123', '-5.00', '.50', '10.', 'abc'];
    for (const amount of badAmounts) {
      expect(() => Money.from({ amount, currency: 'BRL' })).toThrow(InvalidMoneyError);
    }

    expect(() => Money.from({ amount: '10.00', currency: 'brl' })).toThrow(InvalidMoneyError);
    expect(() => Money.from({ amount: '10.00', currency: 'BR' })).toThrow(InvalidMoneyError);
  });

  it('throws on cross-currency operations', () => {
    const brl = Money.from({ amount: '10.00', currency: 'BRL' });
    const usd = Money.from({ amount: '10.00', currency: 'USD' });

    expect(() => brl.add(usd)).toThrow(CurrencyMismatchError);
    expect(() => brl.subtract(usd)).toThrow(CurrencyMismatchError);
    expect(() => brl.isLessThan(usd)).toThrow(CurrencyMismatchError);
    expect(brl.equals(usd)).toBe(false);
  });
});
