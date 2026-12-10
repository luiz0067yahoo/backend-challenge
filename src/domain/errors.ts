export enum FailureCode {
  INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE',
  REVERSAL_NEGATIVE_BALANCE = 'REVERSAL_NEGATIVE_BALANCE',
  WALLET_NOT_FOUND = 'WALLET_NOT_FOUND',
  CURRENCY_MISMATCH = 'CURRENCY_MISMATCH',
  PLAYER_MISMATCH = 'PLAYER_MISMATCH',
  REFERENCE_NOT_FOUND = 'REFERENCE_NOT_FOUND',
  REFERENCE_NOT_PROCESSED = 'REFERENCE_NOT_PROCESSED',
  INVALID_REFERENCE_KIND = 'INVALID_REFERENCE_KIND',
  REFERENCE_MISMATCH = 'REFERENCE_MISMATCH',
  REFERENCE_AMOUNT_MISMATCH = 'REFERENCE_AMOUNT_MISMATCH',
  ALREADY_REVERSED = 'ALREADY_REVERSED',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}

export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'DOMAIN_ERROR',
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidMoneyError extends DomainError {
  constructor(message: string) {
    super(message, 'INVALID_MONEY');
  }
}

export class CurrencyMismatchError extends DomainError {
  constructor(expected: string, actual: string) {
    super(`Currency mismatch: expected ${expected}, got ${actual}`, FailureCode.CURRENCY_MISMATCH);
  }
}

export class InsufficientBalanceError extends DomainError {
  constructor(balance: string, attemptedDebit: string) {
    super(`Insufficient balance (${balance}) for debit (${attemptedDebit})`, FailureCode.INSUFFICIENT_BALANCE);
  }
}

export class InvalidTransactionStateError extends DomainError {
  constructor(currentStatus: string, targetAction: string) {
    super(`Cannot ${targetAction} transaction in terminal or invalid state: ${currentStatus}`, 'INVALID_TRANSACTION_STATE');
  }
}

export class InvalidLedgerEntryError extends DomainError {
  constructor(message: string) {
    super(message, 'INVALID_LEDGER_ENTRY');
  }
}

export class ValidationDomainError extends DomainError {
  constructor(message: string, code = 'VALIDATION_ERROR') {
    super(message, code);
  }
}

export class ConflictDomainError extends DomainError {
  constructor(message: string, code = 'CONFLICT') {
    super(message, code);
  }
}

export class NotFoundDomainError extends DomainError {
  constructor(message: string, code = 'NOT_FOUND') {
    super(message, code);
  }
}
