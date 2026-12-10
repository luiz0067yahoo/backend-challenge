import { randomUUID } from 'node:crypto';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../../config/env';
import { ConflictDomainError, FailureCode } from '../../domain/errors';
import { WagerTransactionRejected } from '../../domain/events/wager-transaction-rejected.event';
import { OutboxMessage } from '../../domain/outbox-message';
import { WagerTransactionStatus } from '../../domain/wager-transaction';
import { APP_CONFIG } from '../../infrastructure/messaging/sqs-event-publisher';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { MetricsService } from '../../infrastructure/observability/metrics.service';
import { WageringRepository } from '../../infrastructure/persistence/wagering.repository';
import { evaluateWagerTransaction } from './transaction-processor.helper';

@Injectable()
export class ProcessPendingReferencesUseCase {
  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  async executeBatch(batchSize = 20): Promise<number> {
    const candidates = await WageringRepository.findDuePendingReferences(
      this.em.getConnection(),
      batchSize,
    );

    let resolvedCount = 0;
    for (const candidate of candidates) {
      const processed = await this.processOne(candidate.id, candidate.walletId);
      if (processed) {
        resolvedCount += 1;
      }
    }
    return resolvedCount;
  }

  async processOne(transactionId: string, walletId: string): Promise<boolean> {
    return this.em.transactional(async (txEm) => {
      const conn = txEm.getConnection();
      const now = new Date();
      const correlationId = randomUUID();

      // Always acquire wallet lock before transaction row lock to match HTTP/SQS lock order.
      const wallet = await WageringRepository.lockWalletById(conn, walletId);
      if (!wallet) return false;

      const tx = await WageringRepository.lockTransactionById(conn, transactionId);
      if (!tx || tx.status !== WagerTransactionStatus.PendingReference) {
        return false;
      }

      if (tx.nextAttemptAt && tx.nextAttemptAt.getTime() > now.getTime()) {
        return false;
      }

      this.metrics.recordPendingReferenceRetry();

      const expectedWalletVersion = wallet.version;
      const outcome = await evaluateWagerTransaction(
        conn,
        wallet,
        tx,
        now,
        correlationId,
        tx.id,
        this.config,
      );

      if (tx.status === WagerTransactionStatus.PendingReference) {
        const firstPending = tx.firstPendingAt ?? tx.createdAt;
        const elapsedMs = now.getTime() - firstPending.getTime();
        const exceededAttempts = tx.pendingAttempts >= this.config.pendingRefMaxAttempts;
        const exceededTtl = elapsedMs >= this.config.pendingRefTtlMs;

        if (exceededAttempts || exceededTtl) {
          tx.reject(FailureCode.REFERENCE_NOT_FOUND, wallet.balance, now);
          const rejectedEvent = OutboxMessage.enqueue(
            WagerTransactionRejected.from(tx, {
              eventId: randomUUID(),
              correlationId,
              causationId: tx.id,
              occurredAt: now,
            }),
          );
          await WageringRepository.updateTransaction(conn, tx);
          await WageringRepository.insertOutboxMessages(conn, [rejectedEvent]);
          this.metrics.recordTransaction(tx.status, tx.kind);
          this.logger.warn('Pending reference expired and rejected', {
            correlationId,
            transactionId: tx.id,
            walletId: tx.walletId,
            providerId: tx.providerId,
            attempts: tx.pendingAttempts,
          });
          return true;
        }

        // Still waiting: update retry schedule without duplicating PendingReference event
        await WageringRepository.updateTransaction(conn, tx);
        return false;
      }

      if (outcome.walletChanged) {
        const updated = await WageringRepository.updateWallet(conn, wallet, expectedWalletVersion);
        if (!updated) {
          this.metrics.recordLockConflict();
          throw new ConflictDomainError('Concurrent wallet version conflict', 'WALLET_CONFLICT');
        }
      }

      await WageringRepository.updateTransaction(conn, tx);

      if (outcome.ledgerEntry) {
        await WageringRepository.insertLedgerEntry(conn, outcome.ledgerEntry);
      }

      if (outcome.outboxMessages.length > 0) {
        await WageringRepository.insertOutboxMessages(conn, outcome.outboxMessages);
      }

      this.metrics.recordTransaction(tx.status, tx.kind);
      this.logger.info('Pending reference transaction resolved', {
        correlationId,
        transactionId: tx.id,
        walletId: tx.walletId,
        providerId: tx.providerId,
        status: tx.status,
      });

      return true;
    });
  }
}
