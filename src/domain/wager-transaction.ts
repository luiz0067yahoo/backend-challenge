import {
  FailureCode,
  InvalidTransactionStateError,
  ValidationDomainError,
} from './errors';
import { Money } from './money';
import { LedgerDirection } from './wallet-ledger-entry';

export enum WagerTransactionKind {
  Opening = 'OPENING',
  Bet = 'BET',
  Win = 'WIN',
  Loss = 'LOSS',
  Refund = 'REFUND',
  Rollback = 'ROLLBACK',
}

export enum WagerTransactionStatus {
  Pending = 'PENDING',
  PendingReference = 'PENDING_REFERENCE',
  Processed = 'PROCESSED',
  Rejected = 'REJECTED',
  Failed = 'FAILED',
}

export interface CreateWagerTransactionProps {
  id: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  payloadHash: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: Money;
  referenceExternalTransactionId?: string;
  createdAt?: Date;
}

export interface CreateOpeningTransactionProps {
  id: string;
  walletId: string;
  playerId: string;
  money: Money;
  observedBalance: Money;
  createdAt?: Date;
}

export interface WagerTransactionState {
  id: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  payloadHash: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: Money;
  referenceExternalTransactionId?: string;
  createdAt: Date;
  status: WagerTransactionStatus;
  referenceTransactionId?: string;
  failureCode?: FailureCode;
  observedBalance?: Money;
  pendingAttempts: number;
  nextAttemptAt?: Date;
  firstPendingAt?: Date;
  processedAt?: Date;
}

export class WagerTransaction {
  private constructor(
    public readonly id: string,
    public readonly providerId: string,
    public readonly externalTransactionId: string,
    public readonly idempotencyKey: string,
    public readonly payloadHash: string,
    public readonly walletId: string,
    public readonly playerId: string,
    public readonly roundId: string,
    public readonly gameId: string,
    public readonly kind: WagerTransactionKind,
    public readonly money: Money,
    public readonly referenceExternalTransactionId: string | undefined,
    public readonly createdAt: Date,
    private _status: WagerTransactionStatus,
    private _referenceTransactionId?: string,
    private _failureCode?: FailureCode,
    private _observedBalance?: Money,
    private _pendingAttempts: number = 0,
    private _nextAttemptAt?: Date,
    private _firstPendingAt?: Date,
    private _processedAt?: Date,
  ) {}

  static create(props: CreateWagerTransactionProps): WagerTransaction {
    if (props.kind === WagerTransactionKind.Opening) {
      throw new ValidationDomainError('OPENING transaction cannot be submitted externally');
    }

    if (
      (props.kind === WagerTransactionKind.Refund || props.kind === WagerTransactionKind.Rollback) &&
      !props.referenceExternalTransactionId
    ) {
      throw new ValidationDomainError(`${props.kind} requires referenceExternalTransactionId`);
    }

    if (props.kind !== WagerTransactionKind.Loss && !props.money.isPositive()) {
      throw new ValidationDomainError(`${props.kind} amount must be greater than zero`);
    }

    return new WagerTransaction(
      props.id,
      props.providerId,
      props.externalTransactionId,
      props.idempotencyKey,
      props.payloadHash,
      props.walletId,
      props.playerId,
      props.roundId,
      props.gameId,
      props.kind,
      props.money,
      props.referenceExternalTransactionId,
      props.createdAt ?? new Date(),
      WagerTransactionStatus.Pending,
    );
  }

  static createOpening(props: CreateOpeningTransactionProps): WagerTransaction {
    const now = props.createdAt ?? new Date();
    const extId = `opening:${props.walletId}`;
    return new WagerTransaction(
      props.id,
      'internal',
      extId,
      `internal:${extId}`,
      'opening',
      props.walletId,
      props.playerId,
      extId,
      'opening',
      WagerTransactionKind.Opening,
      props.money,
      undefined,
      now,
      WagerTransactionStatus.Processed,
      undefined,
      undefined,
      props.observedBalance,
      0,
      undefined,
      undefined,
      now,
    );
  }

  static rehydrate(state: WagerTransactionState): WagerTransaction {
    return new WagerTransaction(
      state.id,
      state.providerId,
      state.externalTransactionId,
      state.idempotencyKey,
      state.payloadHash,
      state.walletId,
      state.playerId,
      state.roundId,
      state.gameId,
      state.kind,
      state.money,
      state.referenceExternalTransactionId,
      state.createdAt,
      state.status,
      state.referenceTransactionId,
      state.failureCode,
      state.observedBalance,
      state.pendingAttempts,
      state.nextAttemptAt,
      state.firstPendingAt,
      state.processedAt,
    );
  }

  get status(): WagerTransactionStatus {
    return this._status;
  }

  get referenceTransactionId(): string | undefined {
    return this._referenceTransactionId;
  }

  get failureCode(): FailureCode | undefined {
    return this._failureCode;
  }

  get observedBalance(): Money | undefined {
    return this._observedBalance;
  }

  get pendingAttempts(): number {
    return this._pendingAttempts;
  }

  get nextAttemptAt(): Date | undefined {
    return this._nextAttemptAt;
  }

  get firstPendingAt(): Date | undefined {
    return this._firstPendingAt;
  }

  get processedAt(): Date | undefined {
    return this._processedAt;
  }

  markProcessed(
    referenceTransactionId: string | undefined,
    observedBalance: Money,
    at: Date = new Date(),
  ): void {
    if (this.isTerminal()) {
      throw new InvalidTransactionStateError(this._status, 'markProcessed');
    }
    this._status = WagerTransactionStatus.Processed;
    this._referenceTransactionId = referenceTransactionId;
    this._observedBalance = observedBalance;
    this._failureCode = undefined;
    this._nextAttemptAt = undefined;
    this._processedAt = at;
  }

  markPendingReference(
    observedBalance: Money,
    now: Date = new Date(),
    baseDelayMs = 500,
    maxDelayMs = 15000,
  ): void {
    if (this.isTerminal()) {
      throw new InvalidTransactionStateError(this._status, 'markPendingReference');
    }
    if (this._status === WagerTransactionStatus.Pending) {
      this._status = WagerTransactionStatus.PendingReference;
      this._firstPendingAt = now;
      this._pendingAttempts = 0;
      this._nextAttemptAt = new Date(now.getTime() + baseDelayMs);
    } else {
      this._pendingAttempts += 1;
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (this._pendingAttempts - 1));
      this._nextAttemptAt = new Date(now.getTime() + delay);
    }
    this._observedBalance = observedBalance;
  }

  reject(code: FailureCode, observedBalance: Money, at: Date = new Date()): void {
    if (this.isTerminal()) {
      throw new InvalidTransactionStateError(this._status, 'reject');
    }
    this._status = WagerTransactionStatus.Rejected;
    this._failureCode = code;
    this._observedBalance = observedBalance;
    this._nextAttemptAt = undefined;
    this._processedAt = at;
  }

  fail(code: FailureCode, at: Date = new Date()): void {
    if (this.isTerminal()) {
      throw new InvalidTransactionStateError(this._status, 'fail');
    }
    this._status = WagerTransactionStatus.Failed;
    this._failureCode = code;
    this._nextAttemptAt = undefined;
    this._processedAt = at;
  }

  isTerminal(): boolean {
    return (
      this._status === WagerTransactionStatus.Processed ||
      this._status === WagerTransactionStatus.Rejected ||
      this._status === WagerTransactionStatus.Failed
    );
  }

  affectsBalance(): boolean {
    return this.kind !== WagerTransactionKind.Loss;
  }

  requiresReference(): boolean {
    return (
      this.kind === WagerTransactionKind.Refund ||
      this.kind === WagerTransactionKind.Rollback
    );
  }

  matchesPayload(payloadHash: string): boolean {
    return this.payloadHash === payloadHash;
  }

  ledgerDirectionFor(reference?: WagerTransaction): LedgerDirection {
    switch (this.kind) {
      case WagerTransactionKind.Opening:
      case WagerTransactionKind.Win:
      case WagerTransactionKind.Refund:
        return LedgerDirection.Credit;
      case WagerTransactionKind.Bet:
        return LedgerDirection.Debit;
      case WagerTransactionKind.Rollback: {
        if (!reference) {
          throw new ValidationDomainError('Rollback requires reference transaction to determine direction');
        }
        if (reference.kind === WagerTransactionKind.Bet) {
          return LedgerDirection.Credit;
        }
        if (
          reference.kind === WagerTransactionKind.Win ||
          reference.kind === WagerTransactionKind.Refund
        ) {
          return LedgerDirection.Debit;
        }
        throw new ValidationDomainError(`Cannot rollback transaction of kind ${reference.kind}`);
      }
      case WagerTransactionKind.Loss:
        throw new ValidationDomainError('LOSS transaction does not produce a ledger entry');
    }
  }
}
