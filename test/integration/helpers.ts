import 'reflect-metadata';
import {
  CreateQueueCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  PurgeQueueCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { MikroORM } from '@mikro-orm/core';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../src/app.module';
import { AppConfig, loadConfig } from '../../src/config/env';
import { createSqsClient } from '../../src/infrastructure/messaging/sqs.client';
import { buildMikroOrmConfig } from '../../src/infrastructure/persistence/mikro-orm.config';
import { WageringRepository } from '../../src/infrastructure/persistence/wagering.repository';

export async function createTestOrm(databaseUrl?: string): Promise<MikroORM> {
  const orm = await MikroORM.init<PostgreSqlDriver>(buildMikroOrmConfig(databaseUrl));
  await orm.getMigrator().up();
  return orm;
}

export async function resetDatabase(orm: MikroORM): Promise<void> {
  const conn = orm.em.getConnection();
  await conn.execute(
    'TRUNCATE TABLE outbox_messages, inbox_messages, wallet_ledger_entries, wager_transactions, wallets RESTART IDENTITY CASCADE',
  );
}

export async function ensureSqsQueues(sqs: SQSClient, config: AppConfig): Promise<void> {
  const ensureFifo = async (name: string, attributes: Record<string, string> = {}) => {
    try {
      const res = await sqs.send(new GetQueueUrlCommand({ QueueName: name }));
      return res.QueueUrl!;
    } catch {
      const res = await sqs.send(
        new CreateQueueCommand({
          QueueName: name,
          Attributes: {
            FifoQueue: 'true',
            ContentBasedDeduplication: 'false',
            ...attributes,
          },
        }),
      );
      return res.QueueUrl!;
    }
  };

  const dlqUrl = await ensureFifo('wager-transactions-dlq.fifo');
  const dlqAttr = await sqs.send(
    new GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ['QueueArn'] }),
  );
  const dlqArn = dlqAttr.Attributes?.QueueArn;

  await ensureFifo('wager-transactions.fifo', {
    ...(dlqArn
      ? {
          RedrivePolicy: JSON.stringify({
            deadLetterTargetArn: dlqArn,
            maxReceiveCount: String(config.sqsMaxReceiveCount),
          }),
        }
      : {}),
  });

  await ensureFifo('wager-events.fifo');
}

export async function purgeQueues(sqs: SQSClient, config: AppConfig): Promise<void> {
  for (const url of [config.sqsQueueUrl, config.sqsDlqUrl, config.sqsEventsQueueUrl]) {
    await sqs.send(new PurgeQueueCommand({ QueueUrl: url })).catch(() => undefined);
  }
}

export async function readAllMessages(sqs: SQSClient, queueUrl: string): Promise<string[]> {
  const bodies: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const res = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 0,
      }),
    );
    const msgs = res.Messages ?? [];
    if (msgs.length === 0) break;
    for (const m of msgs) {
      if (m.Body) bodies.push(m.Body);
    }
  }
  return bodies;
}

export async function createTestApp(
  overrides: Partial<AppConfig> = {},
): Promise<{ app: INestApplication; baseUrl: string; config: AppConfig; orm: MikroORM; sqs: SQSClient }> {
  const config: AppConfig = {
    ...loadConfig(),
    port: 0,
    workersEnabled: false,
    ...overrides,
  };

  const app = await NestFactory.create(AppModule.register(config), {
    logger: false,
  });
  app.enableShutdownHooks();
  await app.init();
  await app.listen(0);

  const server = app.getHttpServer() as { address: () => { port: number } };
  const port = server.address().port;
  const orm = app.get<MikroORM>(MikroORM);
  await orm.getMigrator().up();
  const sqs = createSqsClient(config);

  return {
    app,
    baseUrl: `http://127.0.0.1:${port}`,
    config,
    orm,
    sqs,
  };
}

export async function assertWalletMatchesLedger(orm: MikroORM, walletId: string): Promise<void> {
  const conn = orm.em.getConnection();
  const wallet = await WageringRepository.findWalletById(conn, walletId);
  if (!wallet) {
    throw new Error(`Wallet ${walletId} not found during invariant check`);
  }
  const { calculatedBalance } = await WageringRepository.computeLedgerSum(
    conn,
    wallet.id,
    wallet.currency,
  );
  if (!wallet.balance.equals(calculatedBalance)) {
    throw new Error(
      `Balance mismatch for wallet ${walletId}: stored=${wallet.balance.toString()} ledger=${calculatedBalance.toString()}`,
    );
  }
}
