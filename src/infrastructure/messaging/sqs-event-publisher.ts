import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { Inject, Injectable } from '@nestjs/common';
import { EventPublisherPort } from '../../application/ports/event-publisher.port';
import type { AppConfig } from '../../config/env';
import { OutboxMessage } from '../../domain/outbox-message';

export const APP_CONFIG = Symbol('APP_CONFIG');
export const SQS_CLIENT = Symbol('SQS_CLIENT');

@Injectable()
export class SqsEventPublisher implements EventPublisherPort {
  constructor(
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async publish(message: OutboxMessage): Promise<void> {
    await this.sqs.send(
      new SendMessageCommand({
        QueueUrl: this.config.sqsEventsQueueUrl,
        MessageBody: JSON.stringify(message.payload),
        MessageGroupId: message.aggregateId,
        MessageDeduplicationId: message.id,
        MessageAttributes: {
          eventType: {
            DataType: 'String',
            StringValue: message.eventType,
          },
        },
      }),
    );
  }
}
