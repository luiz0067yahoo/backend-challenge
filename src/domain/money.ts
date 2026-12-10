import Decimal from 'decimal.js';
import { CurrencyMismatchError, InvalidMoneyError } from './errors';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export interface MoneyProps {
  amount: string;
  currency: string;
}

const UNSIGNED_DECIMAL_RE = /^\d+(?:\.\d{1,2})?$/;
const SIGNED_DECIMAL_RE = /^-?\d+(?:\.\d{1,2})?$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

export class Money {
  private constructor(
    private readonly value: Decimal,
    public readonly currency: string,
  ) {}

  static from(props: MoneyProps): Money {
    const currency = Money.normalizeCurrency(props.currency);
    if (typeof props.amount !== 'string' || !UNSIGNED_DECIMAL_RE.test(props.amount)) {
      throw new InvalidMoneyError(`Invalid money amount: "${String(props.amount)}"`);
    }
    const dec = new Decimal(props.amount);
    if (!dec.isFinite() || dec.isNegative()) {
      throw new InvalidMoneyError(`Invalid money amount: "${props.amount}"`);
    }
    return new Money(dec.toDecimalPlaces(2), currency);
  }

  static fromSigned(props: MoneyProps): Money {
    const currency = Money.normalizeCurrency(props.currency);
    if (typeof props.amount !== 'string' || !SIGNED_DECIMAL_RE.test(props.amount)) {
      throw new InvalidMoneyError(`Invalid signed money amount: "${String(props.amount)}"`);
    }
    const dec = new Decimal(props.amount);
    if (!dec.isFinite()) {
      throw new InvalidMoneyError(`Invalid signed money amount: "${props.amount}"`);
    }
    return new Money(dec.toDecimalPlaces(2), currency);
  }

  static zero(currency: string): Money {
    return new Money(new Decimal(0), Money.normalizeCurrency(currency));
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.value.plus(other.value).toDecimalPlaces(2), this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.value.minus(other.value).toDecimalPlaces(2), this.currency);
  }

  negate(): Money {
    return new Money(this.value.negated().toDecimalPlaces(2), this.currency);
  }

  isZero(): boolean {
    return this.value.isZero();
  }

  isPositive(): boolean {
    return this.value.greaterThan(0);
  }

  isNegative(): boolean {
    return this.value.isNegative() && !this.value.isZero();
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.value.lessThan(other.value);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.value.equals(other.value);
  }

  toJSON(): MoneyProps {
    return {
      amount: this.value.toFixed(2),
      currency: this.currency,
    };
  }

  toAmountString(): string {
    return this.value.toFixed(2);
  }

  toString(): string {
    return `${this.value.toFixed(2)} ${this.currency}`;
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }

  private static normalizeCurrency(currency: string): string {
    if (typeof currency !== 'string' || !CURRENCY_RE.test(currency)) {
      throw new InvalidMoneyError(`Invalid ISO-4217 currency: "${String(currency)}"`);
    }
    return currency;
  }
}
