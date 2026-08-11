/**
 * Phase 13: retention vs ingest.
 *
 *   npx tsx scripts/bench-retention.ts
 *   npx tsx scripts/bench-retention.ts 500000 200000 1000
 */

import type { Pool } from 'pg';
import { createPool } from '../src/db/pool';
import { insertLogsCopy } from '../src/logs/log.ingest';
import { purgeExpiredLogs } from '../src/logs/log.retention';
import type { ValidatedLog } from '../src/logs/log.validator';

const SERVICES = ['checkout', 'auth', 'payments', 'orders'] as const;
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const MESSAGES = [
  'payment declined',
  'user logged in',
  'order created',
  'card rejected',
  'database connection failed',
] as const;

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://logingest:logingest@127.0.0.1:5432/logingest';

const NOW = new Date('2026-08-11T00:00:00.000Z');
const EXPIRED_DAY = Date.UTC(2026, 5, 1);
const FRESH_DAY = Date.UTC(2026, 7, 10);

function makeLog(index: number, baseUtc: number): ValidatedLog {
  return {
    timestamp: new Date(baseUtc + (index % 60_000)),
    level: LEVELS[index % LEVELS.length],
    service: SERVICES[index % SERVICES.length],
    message: MESSAGES[index % MESSAGES.length],
    attributes: {
      user_id: String(index % 1000),
      region: index % 2 === 0 ? 'eu-west' : 'us-east',
      retries: index % 5,
    },
  };
}

async function copyAll(pool: Pool, logs: ValidatedLog[], batchSize: number): Promise<number> {
  const started = performance.now();
  for (let offset = 0; offset < logs.length; offset += batchSize) {
    await insertLogsCopy(pool, logs.slice(offset, offset + batchSize));
  }
  return performance.now() - started;
}

type TableStats = {
  live: number;
  dead: number;
  tableBytes: number;
  indexBytes: number;
  deadlocks: number;
};

async function tableStats(pool: Pool): Promise<TableStats> {
  const result = await pool.query<{
    live: string;
    dead: string;
    table_bytes: string;
    index_bytes: string;
    deadlocks: string;
  }>(`
    SELECT
      c.reltuples::bigint::text AS live,
      s.n_dead_tup::text AS dead,
      pg_table_size('logs')::text AS table_bytes,
      pg_indexes_size('logs')::text AS index_bytes,
      d.deadlocks::text AS deadlocks
    FROM pg_class c
    JOIN pg_stat_user_tables s ON s.relid = c.oid
    JOIN pg_stat_database d ON d.datname = current_database()
    WHERE c.relname = 'logs'
  `);
  const row = result.rows[0];
  if (!row) {
    throw new Error('logs stats missing');
  }
  return {
    live: Number(row.live),
    dead: Number(row.dead),
    tableBytes: Number(row.table_bytes),
    indexBytes: Number(row.index_bytes),
    deadlocks: Number(row.deadlocks),
  };
}

function printStats(label: string, stats: TableStats): void {
  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  console.log(
    `${label} live≈${stats.live} dead=${stats.dead} table=${mb(stats.tableBytes)} indexes=${mb(stats.indexBytes)} deadlocks=${stats.deadlocks}`,
  );
}

async function seedExpired(pool: Pool, count: number, batchSize: number): Promise<void> {
  await pool.query('TRUNCATE logs RESTART IDENTITY');
  const logs = Array.from({ length: count }, (_, index) => makeLog(index, EXPIRED_DAY));
  await copyAll(pool, logs, batchSize);
  await pool.query('ANALYZE logs');
}

async function main(): Promise<void> {
  const expiredCount = Number(process.argv[2] ?? 500_000);
  const ingestCount = Number(process.argv[3] ?? 200_000);
  const batchSize = Number(process.argv[4] ?? 1000);
  const fresh = Array.from({ length: ingestCount }, (_, index) => makeLog(index, FRESH_DAY));

  const pool = createPool(DATABASE_URL);

  console.log(`retention bench expired=${expiredCount} ingest=${ingestCount} batch=${batchSize}`);

  await seedExpired(pool, expiredCount, batchSize);
  printStats('after seed', await tableStats(pool));

  const explain = await pool.query(`
    EXPLAIN (ANALYZE, BUFFERS)
    DELETE FROM logs
    WHERE id IN (
      SELECT id
      FROM logs
      WHERE timestamp < $1
      ORDER BY timestamp ASC, id ASC
      LIMIT $2
    )
  `, [new Date('2026-07-12T00:00:00.000Z'), batchSize]);
  console.log('delete batch plan:');
  for (const row of explain.rows as Array<{ 'QUERY PLAN': string }>) {
    console.log(`  ${row['QUERY PLAN']}`);
  }

  await seedExpired(pool, expiredCount, batchSize);
  const ingestOnlyMs = await copyAll(pool, fresh, batchSize);
  console.log(
    `ingest only     ${ingestCount} rows ${Math.round(ingestOnlyMs)}ms  ${((ingestCount / ingestOnlyMs) * 1000).toFixed(0)} logs/sec`,
  );
  printStats('after ingest-only', await tableStats(pool));

  await seedExpired(pool, expiredCount, batchSize);
  const before = await tableStats(pool);
  const ingestStarted = performance.now();
  let ingestMs = 0;
  const ingest = copyAll(pool, fresh, batchSize).then((elapsed) => {
    ingestMs = elapsed;
  });
  const purgeStarted = performance.now();
  const [deleted] = await Promise.all([
    purgeExpiredLogs(pool, { retentionDays: 30, batchSize, now: NOW }),
    ingest,
  ]);
  const purgeMs = performance.now() - purgeStarted;
  const overlapMs = performance.now() - ingestStarted;

  console.log(
    `ingest+purge    ingest ${ingestCount} rows ${Math.round(ingestMs)}ms  ${((ingestCount / ingestMs) * 1000).toFixed(0)} logs/sec`,
  );
  console.log(
    `                 purge  deleted=${deleted} ${Math.round(purgeMs)}ms  ${((deleted / purgeMs) * 1000).toFixed(0)} deletes/sec`,
  );
  console.log(`                 overlap ${Math.round(overlapMs)}ms`);
  printStats('after concurrent', await tableStats(pool));

  const after = await tableStats(pool);
  console.log(
    `delta deadlocks=${after.deadlocks - before.deadlocks} dead_tuples=${after.dead}`,
  );

  const remaining = await pool.query<{ expired: string; fresh: string }>(`
    SELECT
      count(*) FILTER (WHERE timestamp < TIMESTAMPTZ '2026-07-12T00:00:00Z')::text AS expired,
      count(*) FILTER (WHERE timestamp >= TIMESTAMPTZ '2026-07-12T00:00:00Z')::text AS fresh
    FROM logs
  `);
  console.log(`remaining expired=${remaining.rows[0]?.expired} fresh=${remaining.rows[0]?.fresh}`);

  await pool.end();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
