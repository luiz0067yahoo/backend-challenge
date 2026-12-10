import { randomUUID } from 'node:crypto';
import { EntityManager } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '../../config/env';
import {
  ConflictDomainError,
  FailureCode,
  NotFoundDomainError,
} from '../../domain/errors';
import { computeWagerPayloadHash } from '../../domain/idempotency';
import { InboxMessage } from '../../domain/inbox-message';
import { Money, MoneyProps } from '../../domain/money';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../../domain/wager-transaction';
import { APP_CONFIG } from '../../infrastructure/messaging/sqs-event-publisher';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { MetricsService } from '../../infrastructure/observability/metrics.service';
import {
  getPgConstraintName,
  getPgErrorCode,
  WageringRepository,
} from '../../infrastructure/persistence/wagering.repository';
import { evaluateWagerTransaction } from './transaction-processor.helper';

export interface InboxContext {
  messageId: string;
  consumerName: string;
  payloadHash: string;
}

export interface ProcessWagerTransactionCommand {
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: MoneyProps;
  referenceExternalTransactionId?: string;
  correlationId: string;
  inbox?: InboxContext;
}

export interface ProcessWagerTransactionResult {
  transactionId: string;
  status: WagerTransactionStatus;
  balance: MoneyProps;
  idempotentReplay: boolean;
  failureCode?: FailureCode;
  inboxDuplicate?: boolean;
}

const MAX_TRANSIENT_DB_RETRIES = 3;

@Injectable()
export class ProcessWagerTransactionUseCase {
  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  async execute(cmd: ProcessWagerTransactionCommand): Promise<ProcessWagerTransactionResult> {
    const startedAt = performance.now();
    const money = Money.from(cmd.money);
    const payloadHash = computeWagerPayloadHash({
      providerId: cmd.providerId,
      externalTransactionId: cmd.externalTransactionId,
      playerId: cmd.playerId,
      walletId: cmd.walletId,
      roundId: cmd.roundId,
      gameId: cmd.gameId,
      kind: cmd.kind,
      money: money.toJSON(),
      ...(cmd.referenceExternalTransactionId !== undefined
        ? { referenceExternalTransactionId: cmd.referenceExternalTransactionId }
        : {}),
    });

    if (!cmd.inbox) {
      const existing = await WageringRepository.findTransactionByIdempotencyKey(
        this.em.getConnection(),
        cmd.idempotencyKey,
      );
      if (existing) {
        return this.buildReplayResult(existing, payloadHash, cmd.correlationId);
      }
    }

    let attempt = 0;
    while (true) {
      try {
        const result = await this.executeOnce(cmd, money, payloadHash);
        this.metrics.observeProcessingLatency(performance.now() - startedAt);
        return result;
      } catch (err) {
        const code = getPgErrorCode(err);

        if (code === '40001' || code === '40P01') {
          this.metrics.recordLockConflict();
          attempt += 1;
          if (attempt <= MAX_TRANSIENT_DB_RETRIES) {
            await Bun.sleep(15 * attempt);
            continue;
          }
          throw err;
        }

        if (code === '23505') {
          const constraint = getPgConstraintName(err);
          if (constraint === 'uq_inbox_consumer_message' && cmd.inbox) {
            this.metrics.recordInboxDuplicate();
            const existing = await WageringRepository.findTransactionByIdempotencyKey(
              this.em.getConnection(),
              cmd.idempotencyKey,
            );
            if (existing) {
              return {
                ...this.buildReplayResult(existing, payloadHash, cmd.correlationId, false),
                inboxDuplicate: true,
              };
            }
          }

          const byKey = await WageringRepository.findTransactionByIdempotencyKey(
            this.em.getConnection(),
            cmd.idempotencyKey,
          );
          if (byKey) {
            return this.buildReplayResult(byKey, payloadHash, cmd.correlationId);
          }

          throw new ConflictDomainError(
            'Duplicate externalTransactionId with different Idempotency-Key',
            'DUPLICATE_EXTERNAL_TRANSACTION',
          );
        }

        throw err;
      }
    }
  }

  private async executeOnce(
    cmd: ProcessWagerTransactionCommand,
    money: Money,
    payloadHash: string,
  ): Promise<ProcessWagerTransactionResult> {
    return this.em.transactional(async (txEm) => {
      const conn = txEm.getConnection();
      const now = new Date();

      if (cmd.inbox) {
        const existingInbox = await WageringRepository.findInboxMessage(
          conn,
          cmd.inbox.consumerName,
          cmd.inbox.messageId,
        );
        if (existingInbox?.isProcessed()) {
          this.metrics.recordInboxDuplicate();
          const existingTx = await WageringRepository.findTransactionByIdempotencyKey(
            conn,
            cmd.idempotencyKey,
          );
          if (existingTx) {
            return {
              ...this.buildReplayResult(existingTx, payloadHash, cmd.correlationId, false),
              inboxDuplicate: true,
            };
          }
          return {
            transactionId: existingInbox.id,
            status: WagerTransactionStatus.Processed,
            balance: Money.zero(money.currency).toJSON(),
            idempotentReplay: true,
            inboxDuplicate: true,
          };
        }
      }

      const wallet = await WageringRepository.lockWalletById(conn, cmd.walletId);
      if (!wallet) {
        throw new NotFoundDomainError(
          `Wallet ${cmd.walletId} not found`,
          FailureCode.WALLET_NOT_FOUND,
        );
      }

      const existingByKey = await WageringRepository.findTransactionByIdempotencyKey(
        conn,
        cmd.idempotencyKey,
      );
      if (existingByKey) {
        if (!existingByKey.matchesPayload(payloadHash)) {
          throw new ConflictDomainError(
            'Idempotency-Key already used with a different payload',
            'IDEMPOTENCY_CONFLICT',
          );
        }
        if (cmd.inbox) {
          const inboxMsg = InboxMessage.receive({
            id: randomUUID(),
            messageId: cmd.inbox.messageId,
            consumerName: cmd.inbox.consumerName,
            payloadHash: cmd.inbox.payloadHash,
            receivedAt: now,
          });
          inboxMsg.markProcessed(now);
          await WageringRepository.insertInboxMessage(conn, inboxMsg);
        }
        return this.buildReplayResult(existingByKey, payloadHash, cmd.correlationId);
      }

      const existingByExt = await WageringRepository.findTransactionByProviderExt(
        conn,
        cmd.providerId,
        cmd.externalTransactionId,
      );
      if (existingByExt) {
        throw new ConflictDomainError(
          'externalTransactionId already exists for this provider with another Idempotency-Key',
          'DUPLICATE_EXTERNAL_TRANSACTION',
        );
      }

      const tx = WagerTransaction.create({
        id: randomUUID(),
        providerId: cmd.providerId,
        externalTransactionId: cmd.externalTransactionId,
        idempotencyKey: cmd.idempotencyKey,
        payloadHash,
        walletId: cmd.walletId,
        playerId: cmd.playerId,
        roundId: cmd.roundId,
        gameId: cmd.gameId,
        kind: cmd.kind,
        money,
        referenceExternalTransactionId: cmd.referenceExternalTransactionId,
        createdAt: now,
      });

      const expectedWalletVersion = wallet.version;
      const outcome = await evaluateWagerTransaction(
        conn,
        wallet,
        tx,
        now,
        cmd.correlationId,
        cmd.inbox?.messageId,
        this.config,
      );

      if (outcome.walletChanged) {
        const updated = await WageringRepository.updateWallet(conn, wallet, expectedWalletVersion);
        if (!updated) {
          this.metrics.recordLockConflict();
          throw new ConflictDomainError('Concurrent wallet version conflict', 'WALLET_CONFLICT');
        }
      }

      await WageringRepository.insertTransaction(conn, tx);

      if (outcome.ledgerEntry) {
        await WageringRepository.insertLedgerEntry(conn, outcome.ledgerEntry);
      }

      if (outcome.outboxMessages.length > 0) {
        await WageringRepository.insertOutboxMessages(conn, outcome.outboxMessages);
      }

      if (cmd.inbox) {
        const inboxMsg = InboxMessage.receive({
          id: randomUUID(),
          messageId: cmd.inbox.messageId,
          consumerName: cmd.inbox.consumerName,
          payloadHash: cmd.inbox.payloadHash,
          receivedAt: now,
        });
        inboxMsg.markProcessed(now);
        await WageringRepository.insertInboxMessage(conn, inboxMsg);
      }

      this.metrics.recordTransaction(tx.status, tx.kind);
      this.logger.info('Wager transaction processed', {
        correlationId: cmd.correlationId,
        messageId: cmd.inbox?.messageId,
        transactionId: tx.id,
        walletId: tx.walletId,
        providerId: tx.providerId,
        kind: tx.kind,
        status: tx.status,
        failureCode: tx.failureCode,
      });

      return {
        transactionId: tx.id,
        status: tx.status,
        balance: (tx.observedBalance ?? wallet.balance).toJSON(),
        idempotentReplay: false,
        ...(tx.failureCode ? { failureCode: tx.failureCode } : {}),
      };
    });
  }

  private buildReplayResult(
    existing: WagerTransaction,
    payloadHash: string,
    correlationId: string,
    countMetric = true,
  ): ProcessWagerTransactionResult {
    if (!existing.matchesPayload(payloadHash)) {
      throw new ConflictDomainError(
        'Idempotency-Key already used with a different payload',
        'IDEMPOTENCY_CONFLICT',
      );
    }

    if (countMetric) {
      this.metrics.recordIdempotentReplay();
    }

    this.logger.info('Idempotent wager replay served', {
      correlationId,
      transactionId: existing.id,
      walletId: existing.walletId,
      providerId: existing.providerId,
      status: existing.status,
    });

    return {
      transactionId: existing.id,
      status: existing.status,
      balance: (existing.observedBalance ?? Money.zero(existing.money.currency)).toJSON(),
      idempotentReplay: true,
      ...(existing.failureCode ? { failureCode: existing.failureCode } : {}),
    };
  }
}
