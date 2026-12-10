import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AppConfig } from '../../config/env';
import { APP_CONFIG } from '../../infrastructure/messaging/sqs-event-publisher';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { MetricsService } from '../../infrastructure/observability/metrics.service';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';
import { EVENT_PUBLISHER_PORT, type EventPublisherPort } from '../ports/event-publisher.port';

@Injectable()
export class OutboxPublisherWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private inFlight?: Promise<void>;

  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(EVENT_PUBLISHER_PORT) private readonly publisher: EventPublisherPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  onModuleInit(): void {
    if (!this.config.workersEnabled) return;
    this.stopped = false;
    this.scheduleNext(100);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
  }

  async flushOnce(): Promise<number> {
    let publishedCount = 0;

    await this.em.transactional(async (txEm) => {
      const conn = txEm.getConnection();
      const batch = await WageringRepository.claimDueOutboxBatch(conn, this.config.outboxBatchSize);

      for (const msg of batch) {
        const now = new Date();
        try {
          await this.publisher.publish(msg);
          msg.markPublished(now);
          await WageringRepository.updateOutboxMessage(conn, msg);
          publishedCount += 1;
        } catch (err) {
          msg.scheduleRetry(now);
          await WageringRepository.updateOutboxMessage(conn, msg);
          this.metrics.recordOutboxRetry();
          this.logger.warn('Failed to publish outbox event, scheduled retry', {
            transactionId: msg.aggregateId,
            eventType: msg.eventType,
            attempts: msg.attempts,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });

    const lag = await WageringRepository.getOutboxLagStats(this.em.getConnection());
    this.metrics.setOutboxLag(lag.pendingCount, lag.oldestAgeSeconds);

    return publishedCount;
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.runTick()
        .catch((err) => {
          this.logger.error('Outbox publisher tick failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          this.inFlight = undefined;
          this.scheduleNext(this.config.outboxPollIntervalMs);
        });
    }, delayMs);
  }

  private async runTick(): Promise<void> {
    if (this.stopped) return;
    await this.flushOnce();
  }
}
