import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  Message,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AppConfig } from '../../config/env';
import {
  ConflictDomainError,
  InvalidMoneyError,
  NotFoundDomainError,
  ValidationDomainError,
} from '../../domain/errors';
import { computeGenericPayloadHash } from '../../domain/idempotency';
import { WagerTransactionKind } from '../../domain/wager-transaction';
import { APP_CONFIG, SQS_CLIENT } from '../../infrastructure/messaging/sqs-event-publisher';
import { StructuredLogger } from '../../infrastructure/observability/logger.service';
import { MetricsService } from '../../infrastructure/observability/metrics.service';
import { sqsWagerMessageSchema } from '../dto/schemas';
import { ProcessWagerTransactionUseCase } from '../use-cases/process-wager-transaction.use-case';

const CONSUMER_NAME = 'sqs-wager-consumer';

@Injectable()
export class SqsWagerConsumer implements OnModuleInit, OnModuleDestroy {
  private stopped = false;
  private loopPromise?: Promise<void>;
  private activeMessages = new Set<Promise<void>>();

  constructor(
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(ProcessWagerTransactionUseCase)
    private readonly processUseCase: ProcessWagerTransactionUseCase,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  onModuleInit(): void {
    if (!this.config.workersEnabled) return;
    this.stopped = false;
    this.loopPromise = this.pollLoop();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.loopPromise) {
      await this.loopPromise;
    }
    if (this.activeMessages.size > 0) {
      await Promise.allSettled([...this.activeMessages]);
    }
  }

  async pollOnce(): Promise<number> {
    const response = await this.sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: this.config.sqsQueueUrl,
        MaxNumberOfMessages: this.config.sqsMaxMessages,
        WaitTimeSeconds: this.config.sqsPollWaitSeconds,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
        MessageAttributeNames: ['All'],
      }),
    );

    const messages = response.Messages ?? [];
    if (messages.length === 0) return 0;

    const tasks = messages.map((msg) => {
      const p = this.handleMessage(msg).finally(() => {
        this.activeMessages.delete(p);
      });
      this.activeMessages.add(p);
      return p;
    });

    await Promise.all(tasks);
    return messages.length;
  }

  async handleMessage(msg: Message): Promise<void> {
    if (!msg.ReceiptHandle || !msg.Body) return;

    if (this.stopped) {
      await this.resetVisibility(msg.ReceiptHandle);
      return;
    }

    const correlationId = randomUUID();
    const receiveCount = Number.parseInt(msg.Attributes?.ApproximateReceiveCount ?? '1', 10) || 1;
    let parsedEnvelope: unknown;

    try {
      parsedEnvelope = JSON.parse(msg.Body);
    } catch {
      await this.sendToDlqAndAck(msg, 'INVALID_JSON', correlationId);
      return;
    }

    const validated = sqsWagerMessageSchema.safeParse(parsedEnvelope);
    if (!validated.success) {
      await this.sendToDlqAndAck(msg, 'INVALID_SCHEMA', correlationId);
      return;
    }

    const envelope = validated.data;
    const idempotencyKey =
      envelope.data.idempotencyKey ??
      `${envelope.data.providerId}:${envelope.data.externalTransactionId}`;

    try {
      await this.processUseCase.execute({
        providerId: envelope.data.providerId,
        externalTransactionId: envelope.data.externalTransactionId,
        idempotencyKey,
        playerId: envelope.data.playerId,
        walletId: envelope.data.walletId,
        roundId: envelope.data.roundId,
        gameId: envelope.data.gameId,
        kind: envelope.data.kind as WagerTransactionKind,
        money: envelope.data.money,
        referenceExternalTransactionId: envelope.data.referenceExternalTransactionId,
        correlationId,
        inbox: {
          messageId: envelope.messageId,
          consumerName: CONSUMER_NAME,
          payloadHash: computeGenericPayloadHash(envelope),
        },
      });

      await this.ack(msg.ReceiptHandle);
    } catch (err) {
      if (
        err instanceof InvalidMoneyError ||
        err instanceof ValidationDomainError ||
        err instanceof ConflictDomainError ||
        err instanceof NotFoundDomainError
      ) {
        await this.sendToDlqAndAck(msg, err.code, correlationId, envelope.messageId);
        return;
      }

      this.logger.error('Transient error processing SQS wager message', {
        correlationId,
        messageId: envelope.messageId,
        receiveCount,
        error: err instanceof Error ? err.message : String(err),
      });

      if (receiveCount >= this.config.sqsMaxReceiveCount) {
        await this.sendToDlqAndAck(
          msg,
          'MAX_RETRIES_EXCEEDED',
          correlationId,
          envelope.messageId,
        );
        return;
      }

      const backoffSeconds = Math.min(60, 2 ** receiveCount);
      this.metrics.recordSqsRetry();
      await this.sqs
        .send(
          new ChangeMessageVisibilityCommand({
            QueueUrl: this.config.sqsQueueUrl,
            ReceiptHandle: msg.ReceiptHandle,
            VisibilityTimeout: backoffSeconds,
          }),
        )
        .catch(() => undefined);
    }
  }

  private async pollLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.pollOnce();
      } catch (err) {
        if (this.stopped) break;
        this.logger.error('SQS poll loop error', {
          error: err instanceof Error ? err.message : String(err),
        });
        await Bun.sleep(1000);
      }
    }
  }

  private async ack(receiptHandle: string): Promise<void> {
    await this.sqs.send(
      new DeleteMessageCommand({
        QueueUrl: this.config.sqsQueueUrl,
        ReceiptHandle: receiptHandle,
      }),
    );
  }

  private async resetVisibility(receiptHandle: string): Promise<void> {
    await this.sqs
      .send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: this.config.sqsQueueUrl,
          ReceiptHandle: receiptHandle,
          VisibilityTimeout: 0,
        }),
      )
      .catch(() => undefined);
  }

  private async sendToDlqAndAck(
    msg: Message,
    reason: string,
    correlationId: string,
    messageId?: string,
  ): Promise<void> {
    const groupId = messageId ?? msg.MessageId ?? randomUUID();
    const dedupId = `${groupId}:${reason}:${Date.now()}`;

    await this.sqs.send(
      new SendMessageCommand({
        QueueUrl: this.config.sqsDlqUrl,
        MessageBody: msg.Body ?? '',
        MessageGroupId: groupId,
        MessageDeduplicationId: dedupId,
        MessageAttributes: {
          failureReason: {
            DataType: 'String',
            StringValue: reason,
          },
          correlationId: {
            DataType: 'String',
            StringValue: correlationId,
          },
        },
      }),
    );

    this.metrics.recordSqsDlq();
    this.logger.warn('Message moved to SQS DLQ', {
      correlationId,
      messageId: messageId ?? msg.MessageId,
      reason,
    });

    if (msg.ReceiptHandle) {
      await this.ack(msg.ReceiptHandle);
    }
  }
}
