import { EntitySchema } from '@mikro-orm/core';

export interface WagerTransactionRecord {
  id: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  payloadHash: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: string;
  amount: string;
  currency: string;
  referenceExternalTransactionId?: string | null;
  referenceTransactionId?: string | null;
  status: string;
  failureCode?: string | null;
  observedBalance?: string | null;
  pendingAttempts: number;
  nextAttemptAt?: Date | null;
  firstPendingAt?: Date | null;
  createdAt: Date;
  processedAt?: Date | null;
}

export const WagerTransactionSchema = new EntitySchema<WagerTransactionRecord>({
  name: 'WagerTransactionRecord',
  tableName: 'wager_transactions',
  properties: {
    id: { type: 'uuid', primary: true },
    providerId: { type: 'varchar', length: 128, fieldName: 'provider_id' },
    externalTransactionId: { type: 'varchar', length: 255, fieldName: 'external_transaction_id' },
    idempotencyKey: { type: 'varchar', length: 255, fieldName: 'idempotency_key' },
    payloadHash: { type: 'character', length: 64, fieldName: 'payload_hash' },
    walletId: { type: 'uuid', fieldName: 'wallet_id' },
    playerId: { type: 'varchar', length: 128, fieldName: 'player_id' },
    roundId: { type: 'varchar', length: 255, fieldName: 'round_id' },
    gameId: { type: 'varchar', length: 255, fieldName: 'game_id' },
    kind: { type: 'varchar', length: 32 },
    amount: { type: 'decimal', precision: 20, scale: 2 },
    currency: { type: 'character', length: 3 },
    referenceExternalTransactionId: {
      type: 'varchar',
      length: 255,
      nullable: true,
      fieldName: 'reference_external_transaction_id',
    },
    referenceTransactionId: {
      type: 'uuid',
      nullable: true,
      fieldName: 'reference_transaction_id',
    },
    status: { type: 'varchar', length: 32 },
    failureCode: { type: 'varchar', length: 64, nullable: true, fieldName: 'failure_code' },
    observedBalance: {
      type: 'decimal',
      precision: 20,
      scale: 2,
      nullable: true,
      fieldName: 'observed_balance',
    },
    pendingAttempts: { type: 'integer', default: 0, fieldName: 'pending_attempts' },
    nextAttemptAt: { type: 'timestamptz', nullable: true, fieldName: 'next_attempt_at' },
    firstPendingAt: { type: 'timestamptz', nullable: true, fieldName: 'first_pending_at' },
    createdAt: { type: 'timestamptz', fieldName: 'created_at' },
    processedAt: { type: 'timestamptz', nullable: true, fieldName: 'processed_at' },
  },
});
