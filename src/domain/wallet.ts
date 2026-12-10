import { CurrencyMismatchError, InsufficientBalanceError, ValidationDomainError } from './errors';
import { Money } from './money';
import { LedgerDirection, WalletLedgerEntry } from './wallet-ledger-entry';

export interface WalletState {
  id: string;
  playerId: string;
  currency: string;
  balance: Money;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export class Wallet {
  private constructor(
    public readonly id: string,
    public readonly playerId: string,
    public readonly currency: string,
    private _balance: Money,
    private _version: number,
    public readonly createdAt: Date,
    private _updatedAt: Date,
  ) {}

  static open(props: {
    id: string;
    playerId: string;
    initialBalance: Money;
    createdAt?: Date;
  }): Wallet {
    if (!props.playerId.trim()) {
      throw new ValidationDomainError('playerId is required');
    }
    if (props.initialBalance.isNegative()) {
      throw new ValidationDomainError('initialBalance cannot be negative');
    }
    const now = props.createdAt ?? new Date();
    return new Wallet(
      props.id,
      props.playerId,
      props.initialBalance.currency,
      props.initialBalance,
      1,
      now,
      now,
    );
  }

  static rehydrate(state: WalletState): Wallet {
    return new Wallet(
      state.id,
      state.playerId,
      state.currency,
      state.balance,
      state.version,
      state.createdAt,
      state.updatedAt,
    );
  }

  get balance(): Money {
    return this._balance;
  }

  get version(): number {
    return this._version;
  }

  get updatedAt(): Date {
    return this._updatedAt;
  }

  debit(amount: Money, transactionId: string, entryId: string, at: Date = new Date()): WalletLedgerEntry {
    this.assertSameCurrency(amount);
    if (!amount.isPositive()) {
      throw new ValidationDomainError('Debit amount must be positive');
    }
    if (this._balance.isLessThan(amount)) {
      throw new InsufficientBalanceError(this._balance.toString(), amount.toString());
    }

    const before = this._balance;
    const after = before.subtract(amount);
    const entry = WalletLedgerEntry.create({
      id: entryId,
      walletId: this.id,
      transactionId,
      direction: LedgerDirection.Debit,
      money: amount,
      balanceBefore: before,
      balanceAfter: after,
      createdAt: at,
    });

    this._balance = after;
    this._version += 1;
    this._updatedAt = at;
    return entry;
  }

  credit(amount: Money, transactionId: string, entryId: string, at: Date = new Date()): WalletLedgerEntry {
    this.assertSameCurrency(amount);
    if (!amount.isPositive()) {
      throw new ValidationDomainError('Credit amount must be positive');
    }

    const before = this._balance;
    const after = before.add(amount);
    const entry = WalletLedgerEntry.create({
      id: entryId,
      walletId: this.id,
      transactionId,
      direction: LedgerDirection.Credit,
      money: amount,
      balanceBefore: before,
      balanceAfter: after,
      createdAt: at,
    });

    this._balance = after;
    this._version += 1;
    this._updatedAt = at;
    return entry;
  }

  private assertSameCurrency(money: Money): void {
    if (money.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, money.currency);
    }
  }
}
