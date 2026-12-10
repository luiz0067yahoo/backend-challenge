import { describe, expect, it } from 'bun:test';
import {
  createWalletSchema,
  sqsWagerMessageSchema,
  submitWagerTransactionSchema,
} from '../../src/application/dto/schemas';
import { MetricsService } from '../../src/infrastructure/observability/metrics.service';

describe('Validation Schemas and Metrics', () => {
  it('rejects OPENING kind in external HTTP and SQS schemas', () => {
    const httpAttempt = submitWagerTransactionSchema.safeParse({
      providerId: 'prov-a',
      externalTransactionId: 'tx-1',
      playerId: 'player-1',
      walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
      roundId: 'round-1',
      gameId: 'fortune-chimp',
      kind: 'OPENING',
      money: { amount: '10.00', currency: 'BRL' },
    });
    expect(httpAttempt.success).toBe(false);

    const sqsAttempt = sqsWagerMessageSchema.safeParse({
      messageId: 'msg-1',
      type: 'WagerTransactionRequested',
      occurredAt: '2026-12-09T10:00:00.000Z',
      data: {
        providerId: 'prov-a',
        externalTransactionId: 'tx-1',
        playerId: 'player-1',
        walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
        roundId: 'round-1',
        gameId: 'fortune-chimp',
        kind: 'OPENING',
        money: { amount: '10.00', currency: 'BRL' },
      },
    });
    expect(sqsAttempt.success).toBe(false);

    expect(
      createWalletSchema.safeParse({
        playerId: 'player-1',
        initialBalance: { amount: '100.00', currency: 'BRL' },
      }).success,
    ).toBe(true);
  });

  it('exports Prometheus metrics covering counters, gauges, and latency histogram', () => {
    const metrics = new MetricsService();
    metrics.recordTransaction('PROCESSED', 'BET');
    metrics.recordIdempotentReplay();
    metrics.recordInboxDuplicate();
    metrics.recordPendingReferenceRetry();
    metrics.recordOutboxRetry();
    metrics.recordSqsRetry();
    metrics.recordSqsDlq();
    metrics.recordLockConflict();
    metrics.recordReconciliationDivergence();
    metrics.setOutboxLag(3, 1.5);
    metrics.observeProcessingLatency(12.4);

    const text = metrics.toPrometheusText();
    expect(text).toContain('wager_transactions_total{kind="BET",status="PROCESSED"} 1');
    expect(text).toContain('idempotent_replays_total 1');
    expect(text).toContain('inbox_duplicates_total 1');
    expect(text).toContain('outbox_pending_count 3');
    expect(text).toContain('wager_processing_duration_ms_count 1');
  });
});
