import { EntitySchema } from '@mikro-orm/core';

export interface OutboxMessageRecord {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
  attempts: number;
  nextAttemptAt?: Date | null;
  publishedAt?: Date | null;
}

export const OutboxMessageSchema = new EntitySchema<OutboxMessageRecord>({
  name: 'OutboxMessageRecord',
  tableName: 'outbox_messages',
  properties: {
    id: { type: 'uuid', primary: true },
    aggregateId: { type: 'varchar', length: 255, fieldName: 'aggregate_id' },
    eventType: { type: 'varchar', length: 128, fieldName: 'event_type' },
    payload: { type: 'jsonb' },
    occurredAt: { type: 'timestamptz', fieldName: 'occurred_at' },
    attempts: { type: 'integer', default: 0 },
    nextAttemptAt: { type: 'timestamptz', nullable: true, fieldName: 'next_attempt_at' },
    publishedAt: { type: 'timestamptz', nullable: true, fieldName: 'published_at' },
  },
});
