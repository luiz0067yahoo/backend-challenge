import { defineConfig } from '@mikro-orm/postgresql';
import { Migrator } from '@mikro-orm/migrations';
import { loadConfig } from '../../config/env';
import { InboxMessageSchema } from './entities/inbox-message.schema';
import { OutboxMessageSchema } from './entities/outbox-message.schema';
import { WagerTransactionSchema } from './entities/wager-transaction.schema';
import { WalletLedgerEntrySchema } from './entities/wallet-ledger-entry.schema';
import { WalletSchema } from './entities/wallet.schema';
import { Migration202612090001_InitialSchema } from './migrations/Migration202612090001_InitialSchema';

export function buildMikroOrmConfig(databaseUrl?: string) {
  const cfg = loadConfig();
  return defineConfig({
    clientUrl: databaseUrl ?? cfg.databaseUrl,
    entities: [
      WalletSchema,
      WagerTransactionSchema,
      WalletLedgerEntrySchema,
      InboxMessageSchema,
      OutboxMessageSchema,
    ],
    extensions: [Migrator],
    migrations: {
      tableName: 'mikro_orm_migrations',
      migrationsList: [
        {
          name: 'Migration202612090001_InitialSchema',
          class: Migration202612090001_InitialSchema,
        },
      ],
    },
    pool: {
      min: 2,
      max: 20,
    },
    debug: false,
  });
}

export default buildMikroOrmConfig();
