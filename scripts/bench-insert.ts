/**
 * Phase 11: compare insert strategies against PostgreSQL directly.
 *
 *   npx tsx scripts/bench-insert.ts 100000
 */

import { createPool } from '../src/db/pool';
import {
  insertLogsCopy,
  insertLogsMultiRow,
  insertLogsOneByOne,
} from '../src/logs/log.ingest';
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

function makeLog(index: number): ValidatedLog {
  return {
    timestamp: new Date(Date.UTC(2026, 6, 20, 14, 0, 0, index % 60_000)),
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

async function run(
  name: string,
  insert: typeof insertLogsMultiRow,
  logs: ValidatedLog[],
  batchSize: number,
): Promise<void> {
  const pool = createPool(DATABASE_URL);
  await pool.query('TRUNCATE logs RESTART IDENTITY');

  const started = performance.now();
  for (let offset = 0; offset < logs.length; offset += batchSize) {
    await insert(pool, logs.slice(offset, offset + batchSize));
  }
  const elapsedMs = performance.now() - started;
  const perSec = (logs.length / elapsedMs) * 1000;
  const count = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM logs');

  console.log(
    `${name.padEnd(12)} rows=${count.rows[0]?.count} elapsed=${Math.round(elapsedMs)}ms  ${perSec.toFixed(0)} logs/sec`,
  );
  await pool.end();
}

async function main(): Promise<void> {
  const count = Number(process.argv[2] ?? 10_000);
  const batchSize = Number(process.argv[3] ?? 500);
  const logs = Array.from({ length: count }, (_, index) => makeLog(index));
  const skipOneByOne = process.argv.includes('--skip-one');

  console.log(`insert comparison count=${count} batch=${batchSize}`);

  if (!skipOneByOne) {
    await run('one-by-one', insertLogsOneByOne, logs, batchSize);
  }
  await run('multi-row', insertLogsMultiRow, logs, batchSize);
  await run('copy', insertLogsCopy, logs, batchSize);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
