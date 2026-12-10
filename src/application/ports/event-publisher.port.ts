import { OutboxMessage } from '../../domain/outbox-message';

export const EVENT_PUBLISHER_PORT = Symbol('EVENT_PUBLISHER_PORT');

export interface EventPublisherPort {
  publish(message: OutboxMessage): Promise<void>;
}
