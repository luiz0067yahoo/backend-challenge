import { EntitySchema } from '@mikro-orm/core';

export interface InboxMessageRecord {
  id: string;
  messageId: string;
  consumerName: string;
  payloadHash: string;
  receivedAt: Date;
  processedAt?: Date | null;
}

export const InboxMessageSchema = new EntitySchema<InboxMessageRecord>({
  name: 'InboxMessageRecord',
  tableName: 'inbox_messages',
  properties: {
    id: { type: 'uuid', primary: true },
    messageId: { type: 'varchar', length: 255, fieldName: 'message_id' },
    consumerName: { type: 'varchar', length: 128, fieldName: 'consumer_name' },
    payloadHash: { type: 'character', length: 64, fieldName: 'payload_hash' },
    receivedAt: { type: 'timestamptz', fieldName: 'received_at' },
    processedAt: { type: 'timestamptz', nullable: true, fieldName: 'processed_at' },
  },
});
