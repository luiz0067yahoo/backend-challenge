export interface AppConfig {
  nodeEnv: string;
  port: number;
  instanceId: string;
  databaseUrl: string;
  awsRegion: string;
  sqsEndpoint: string;
  sqsQueueUrl: string;
  sqsDlqUrl: string;
  sqsEventsQueueUrl: string;
  workersEnabled: boolean;
  sqsPollWaitSeconds: number;
  sqsMaxMessages: number;
  sqsMaxReceiveCount: number;
  outboxPollIntervalMs: number;
  outboxBatchSize: number;
  pendingRefPollIntervalMs: number;
  pendingRefBaseDelayMs: number;
  pendingRefMaxDelayMs: number;
  pendingRefMaxAttempts: number;
  pendingRefTtlMs: number;
  authEnabled: boolean;
}

function intEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function boolEnv(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  return raw === 'true' || raw === '1';
}

export function loadConfig(): AppConfig {
  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: intEnv('PORT', 3000),
    instanceId: process.env.INSTANCE_ID ?? `instance-${process.pid}`,
    databaseUrl:
      process.env.DATABASE_URL ?? 'postgres://wagering:wagering@localhost:5432/wagering',
    awsRegion: process.env.AWS_REGION ?? 'us-east-1',
    sqsEndpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
    sqsQueueUrl:
      process.env.SQS_QUEUE_URL ??
      'http://localhost:4566/000000000000/wager-transactions.fifo',
    sqsDlqUrl:
      process.env.SQS_DLQ_URL ??
      'http://localhost:4566/000000000000/wager-transactions-dlq.fifo',
    sqsEventsQueueUrl:
      process.env.SQS_EVENTS_QUEUE_URL ??
      'http://localhost:4566/000000000000/wager-events.fifo',
    workersEnabled: boolEnv('WORKERS_ENABLED', true),
    sqsPollWaitSeconds: intEnv('SQS_POLL_WAIT_SECONDS', 5),
    sqsMaxMessages: intEnv('SQS_MAX_MESSAGES', 10),
    sqsMaxReceiveCount: intEnv('SQS_MAX_RECEIVE_COUNT', 3),
    outboxPollIntervalMs: intEnv('OUTBOX_POLL_INTERVAL_MS', 250),
    outboxBatchSize: intEnv('OUTBOX_BATCH_SIZE', 50),
    pendingRefPollIntervalMs: intEnv('PENDING_REF_POLL_INTERVAL_MS', 500),
    pendingRefBaseDelayMs: intEnv('PENDING_REF_BASE_DELAY_MS', 500),
    pendingRefMaxDelayMs: intEnv('PENDING_REF_MAX_DELAY_MS', 15000),
    pendingRefMaxAttempts: intEnv('PENDING_REF_MAX_ATTEMPTS', 8),
    pendingRefTtlMs: intEnv('PENDING_REF_TTL_MS', 120000),
    authEnabled: boolEnv('AUTH_ENABLED', false),
  };
}
