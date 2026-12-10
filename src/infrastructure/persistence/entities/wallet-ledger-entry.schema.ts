import { EntitySchema } from '@mikro-orm/core';

export interface WalletLedgerEntryRecord {
  id: string;
  walletId: string;
  transactionId: string;
  direction: string;
  amount: string;
  currency: string;
  balanceBefore: string;
  balanceAfter: string;
  createdAt: Date;
}

export const WalletLedgerEntrySchema = new EntitySchema<WalletLedgerEntryRecord>({
  name: 'WalletLedgerEntryRecord',
  tableName: 'wallet_ledger_entries',
  properties: {
    id: { type: 'uuid', primary: true },
    walletId: { type: 'uuid', fieldName: 'wallet_id' },
    transactionId: { type: 'uuid', fieldName: 'transaction_id' },
    direction: { type: 'varchar', length: 16 },
    amount: { type: 'decimal', precision: 20, scale: 2 },
    currency: { type: 'character', length: 3 },
    balanceBefore: { type: 'decimal', precision: 20, scale: 2, fieldName: 'balance_before' },
    balanceAfter: { type: 'decimal', precision: 20, scale: 2, fieldName: 'balance_after' },
    createdAt: { type: 'timestamptz', fieldName: 'created_at' },
  },
});
