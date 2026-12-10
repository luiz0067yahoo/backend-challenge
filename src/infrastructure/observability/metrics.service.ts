import { Injectable } from '@nestjs/common';

const LATENCY_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500];

@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, number>();
  private readonly latencyBuckets = new Array<number>(LATENCY_BUCKETS.length + 1).fill(0);
  private latencySum = 0;
  private latencyCount = 0;

  incCounter(name: string, labels: Record<string, string> = {}, value = 1): void {
    const key = this.formatKey(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + value);
  }

  setGauge(name: string, value: number, labels: Record<string, string> = {}): void {
    const key = this.formatKey(name, labels);
    this.gauges.set(key, value);
  }

  observeProcessingLatency(durationMs: number): void {
    this.latencySum += durationMs;
    this.latencyCount += 1;
    for (let i = 0; i < LATENCY_BUCKETS.length; i += 1) {
      const bound = LATENCY_BUCKETS[i];
      if (bound !== undefined && durationMs <= bound) {
        this.latencyBuckets[i] = (this.latencyBuckets[i] ?? 0) + 1;
      }
    }
    const infIdx = LATENCY_BUCKETS.length;
    this.latencyBuckets[infIdx] = (this.latencyBuckets[infIdx] ?? 0) + 1;
  }

  recordTransaction(status: string, kind: string): void {
    this.incCounter('wager_transactions_total', { status, kind });
  }

  recordIdempotentReplay(): void {
    this.incCounter('idempotent_replays_total');
  }

  recordInboxDuplicate(): void {
    this.incCounter('inbox_duplicates_total');
  }

  recordPendingReferenceRetry(): void {
    this.incCounter('pending_reference_retries_total');
  }

  recordOutboxRetry(): void {
    this.incCounter('outbox_retries_total');
  }

  recordSqsRetry(): void {
    this.incCounter('sqs_retries_total');
  }

  recordSqsDlq(): void {
    this.incCounter('sqs_dlq_messages_total');
  }

  recordLockConflict(): void {
    this.incCounter('wallet_lock_conflicts_total');
  }

  recordReconciliationDivergence(): void {
    this.incCounter('reconciliation_divergences_total');
  }

  setOutboxLag(pendingCount: number, oldestAgeSeconds: number): void {
    this.setGauge('outbox_pending_count', pendingCount);
    this.setGauge('outbox_oldest_pending_age_seconds', oldestAgeSeconds);
  }

  toPrometheusText(): string {
    const lines: string[] = [];

    for (const [key, value] of this.counters.entries()) {
      lines.push(`${key} ${value}`);
    }
    for (const [key, value] of this.gauges.entries()) {
      lines.push(`${key} ${value}`);
    }

    lines.push('# TYPE wager_processing_duration_ms histogram');
    for (let i = 0; i < LATENCY_BUCKETS.length; i += 1) {
      lines.push(
        `wager_processing_duration_ms_bucket{le="${LATENCY_BUCKETS[i]}"} ${this.latencyBuckets[i] ?? 0}`,
      );
    }
    lines.push(
      `wager_processing_duration_ms_bucket{le="+Inf"} ${this.latencyBuckets[LATENCY_BUCKETS.length] ?? 0}`,
    );
    lines.push(`wager_processing_duration_ms_sum ${this.latencySum.toFixed(3)}`);
    lines.push(`wager_processing_duration_ms_count ${this.latencyCount}`);

    return `${lines.join('\n')}\n`;
  }

  private formatKey(name: string, labels: Record<string, string>): string {
    const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) return name;
    const serialized = entries.map(([k, v]) => `${k}="${v}"`).join(',');
    return `${name}{${serialized}}`;
  }
}
