import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AppConfig } from '../../config/env';
import { APP_CONFIG } from '../../infrastructure/messaging/sqs-event-publisher';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { ProcessPendingReferencesUseCase } from '../use-cases/process-pending-references.use-case';

@Injectable()
export class PendingReferenceWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private inFlight?: Promise<void>;

  constructor(
    @Inject(ProcessPendingReferencesUseCase)
    private readonly useCase: ProcessPendingReferencesUseCase,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  onModuleInit(): void {
    if (!this.config.workersEnabled) return;
    this.stopped = false;
    this.scheduleNext(200);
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

  async tickOnce(): Promise<number> {
    return this.useCase.executeBatch(20);
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.tickOnce()
        .then(() => undefined)
        .catch((err) => {
          this.logger.error('Pending reference worker tick failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          this.inFlight = undefined;
          this.scheduleNext(this.config.pendingRefPollIntervalMs);
        });
    }, delayMs);
  }
}
