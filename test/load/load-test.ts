import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { MikroORM } from '@mikro-orm/postgresql';
import { buildMikroOrmConfig } from '../../src/infrastructure/persistence/mikro-orm.config';
import { WageringRepository } from '../../src/infrastructure/persistence/wagering.repository';

const BASE_URL = process.env.LOAD_TEST_BASE_URL ?? 'http://127.0.0.1:3000';
const WALLETS = Number.parseInt(process.env.LOAD_WALLETS ?? '10', 10);
const TX_PER_WALLET = Number.parseInt(process.env.LOAD_TX_PER_WALLET ?? '25', 10);
const CONCURRENCY = Number.parseInt(process.env.LOAD_CONCURRENCY ?? '20', 10);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] ?? 0;
}

async function main() {
  const walletIds: { id: string; playerId: string }[] = [];

  for (let i = 0; i < WALLETS; i += 1) {
    const playerId = randomUUID();
    const res = await fetch(`${BASE_URL}/wallets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        playerId,
        initialBalance: { amount: '1000.00', currency: 'BRL' },
      }),
    });
    if (!res.ok) {
      throw new Error(`Failed to create wallet: ${res.status} ${await res.text()}`);
    }
    const w = (await res.json()) as { id: string };
    walletIds.push({ id: w.id, playerId });
  }

  const jobs: (() => Promise<{ ok: boolean; status: number; latencyMs: number }>)[] = [];
  for (const w of walletIds) {
    for (let j = 0; j < TX_PER_WALLET; j += 1) {
      const extId = `load-${w.id}-${j}`;
      jobs.push(async () => {
        const started = performance.now();
        const res = await fetch(`${BASE_URL}/wagering/transactions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': `load:${extId}`,
          },
          body: JSON.stringify({
            providerId: 'load-provider',
            externalTransactionId: extId,
            playerId: w.playerId,
            walletId: w.id,
            roundId: `r-${j}`,
            gameId: 'fortune-chimp',
            kind: j % 3 === 0 ? 'WIN' : 'BET',
            money: { amount: '10.00', currency: 'BRL' },
          }),
        });
        const latencyMs = performance.now() - started;
        return { ok: res.ok || res.status === 422, status: res.status, latencyMs };
      });
    }
  }

  const latencies: number[] = [];
  let errorCount = 0;
  let conflictCount = 0;
  const startedAt = performance.now();

  let cursor = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (cursor < jobs.length) {
      const idx = cursor;
      cursor += 1;
      const job = jobs[idx];
      if (!job) break;
      const result = await job();
      latencies.push(result.latencyMs);
      if (!result.ok) errorCount += 1;
      if (result.status === 409) conflictCount += 1;
    }
  });

  await Promise.all(workers);
  const totalSeconds = (performance.now() - startedAt) / 1000;
  latencies.sort((a, b) => a - b);

  for (const w of walletIds) {
    const rec = await fetch(`${BASE_URL}/wallets/${w.id}/reconciliation`, { method: 'POST' });
    const body = (await rec.json()) as { consistent: boolean };
    if (!body.consistent) {
      throw new Error(`Reconciliation failed for wallet ${w.id}`);
    }
  }

  let outboxLag = { pendingCount: 0, oldestAgeSeconds: 0 };
  if (process.env.DATABASE_URL) {
    const orm = await MikroORM.init(buildMikroOrmConfig(process.env.DATABASE_URL));
    outboxLag = await WageringRepository.getOutboxLagStats(orm.em.getConnection());
    await orm.close(true);
  }

  console.log(
    JSON.stringify(
      {
        totalRequests: jobs.length,
        concurrency: CONCURRENCY,
        durationSeconds: Number(totalSeconds.toFixed(3)),
        throughputRps: Number((jobs.length / totalSeconds).toFixed(2)),
        latencyMs: {
          p50: Number(percentile(latencies, 50).toFixed(2)),
          p95: Number(percentile(latencies, 95).toFixed(2)),
          p99: Number(percentile(latencies, 99).toFixed(2)),
        },
        errorRate: Number((errorCount / jobs.length).toFixed(4)),
        concurrencyConflicts: conflictCount,
        outboxLag,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
