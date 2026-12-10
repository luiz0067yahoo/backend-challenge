import { MikroOrmModule } from '@mikro-orm/nestjs';
import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { EVENT_PUBLISHER_PORT } from './application/ports/event-publisher.port';
import {
  NoopProviderIdentityAdapter,
  PROVIDER_IDENTITY_PORT,
} from './application/ports/provider-identity.port';
import { CreateWalletUseCase } from './application/use-cases/create-wallet.use-case';
import { GetWagerTransactionUseCase } from './application/use-cases/get-wager-transaction.use-case';
import { GetWalletLedgerUseCase } from './application/use-cases/get-wallet-ledger.use-case';
import { GetWalletUseCase } from './application/use-cases/get-wallet.use-case';
import { ProcessPendingReferencesUseCase } from './application/use-cases/process-pending-references.use-case';
import { ProcessWagerTransactionUseCase } from './application/use-cases/process-wager-transaction.use-case';
import { ReconcileWalletUseCase } from './application/use-cases/reconcile-wallet.use-case';
import { OutboxPublisherWorker } from './application/workers/outbox-publisher.worker';
import { PendingReferenceWorker } from './application/workers/pending-reference.worker';
import { SqsWagerConsumer } from './application/workers/sqs-wager-consumer';
import { AppConfig, loadConfig } from './config/env';
import { createSqsClient } from './infrastructure/messaging/sqs.client';
import {
  APP_CONFIG,
  SQS_CLIENT,
  SqsEventPublisher,
} from './infrastructure/messaging/sqs-event-publisher';
import { StructuredLogger } from './infrastructure/observability/logger.service';
import { MetricsService } from './infrastructure/observability/metrics.service';
import { buildMikroOrmConfig } from './infrastructure/persistence/mikro-orm.config';
import { HealthController } from './presentation/controllers/health.controller';
import { MetricsController } from './presentation/controllers/metrics.controller';
import { WageringController } from './presentation/controllers/wagering.controller';
import { WalletsController } from './presentation/controllers/wallets.controller';
import { DomainExceptionFilter } from './presentation/filters/domain-exception.filter';
import { ProviderAuthGuard } from './presentation/guards/provider-auth.guard';

@Module({})
export class AppModule {
  static register(overrides: Partial<AppConfig> = {}): DynamicModule {
    const config: AppConfig = { ...loadConfig(), ...overrides };

    return {
      module: AppModule,
      imports: [MikroOrmModule.forRoot(buildMikroOrmConfig(config.databaseUrl))],
      controllers: [
        WalletsController,
        WageringController,
        HealthController,
        MetricsController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: SQS_CLIENT, useFactory: () => createSqsClient(config) },
        StructuredLogger,
        MetricsService,
        { provide: PROVIDER_IDENTITY_PORT, useClass: NoopProviderIdentityAdapter },
        { provide: EVENT_PUBLISHER_PORT, useClass: SqsEventPublisher },
        CreateWalletUseCase,
        GetWalletUseCase,
        GetWalletLedgerUseCase,
        GetWagerTransactionUseCase,
        ProcessWagerTransactionUseCase,
        ProcessPendingReferencesUseCase,
        ReconcileWalletUseCase,
        OutboxPublisherWorker,
        PendingReferenceWorker,
        SqsWagerConsumer,
        { provide: APP_GUARD, useClass: ProviderAuthGuard },
        { provide: APP_FILTER, useClass: DomainExceptionFilter },
      ],
      exports: [
        APP_CONFIG,
        SQS_CLIENT,
        StructuredLogger,
        MetricsService,
        CreateWalletUseCase,
        GetWalletUseCase,
        GetWalletLedgerUseCase,
        GetWagerTransactionUseCase,
        ProcessWagerTransactionUseCase,
        ProcessPendingReferencesUseCase,
        ReconcileWalletUseCase,
        OutboxPublisherWorker,
        PendingReferenceWorker,
        SqsWagerConsumer,
      ],
    };
  }
}
