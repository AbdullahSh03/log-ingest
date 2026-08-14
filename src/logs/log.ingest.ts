import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Pool } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import type { ValidatedLog } from './log.validator';

export async function insertLogsOneByOne(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  for (const log of logs) {
    await pool.query(
      `
        INSERT INTO logs (timestamp, level, service, message, attributes)
        VALUES ($1, $2, $3, $4, $5::jsonb)
      `,
      [log.timestamp, log.level, log.service, log.message, JSON.stringify(log.attributes)],
    );
  }

  return logs.length;
}

export async function insertLogsMultiRow(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  if (logs.length === 0) {
    return 0;
  }

  const values: unknown[] = [];
  const placeholders = logs.map((log, index) => {
    const offset = index * 5;
    values.push(
      log.timestamp,
      log.level,
      log.service,
      log.message,
      JSON.stringify(log.attributes),
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}::jsonb)`;
  });

  await pool.query(
    `
      INSERT INTO logs (timestamp, level, service, message, attributes)
      VALUES ${placeholders.join(', ')}
    `,
    values,
  );

  return logs.length;
}

export async function insertLogsUnnest(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  if (logs.length === 0) {
    return 0;
  }

  const timestamps: Date[] = [];
  const levels: string[] = [];
  const services: string[] = [];
  const messages: string[] = [];
  const attributes: string[] = [];

  for (const log of logs) {
    timestamps.push(log.timestamp);
    levels.push(log.level);
    services.push(log.service);
    messages.push(log.message);
    attributes.push(JSON.stringify(log.attributes));
  }

  await pool.query(
    `
      INSERT INTO logs (timestamp, level, service, message, attributes)
      SELECT t, l::log_level, s, m, a
      FROM UNNEST($1::timestamptz[], $2::text[], $3::text[], $4::text[], $5::jsonb[])
        AS u(t, l, s, m, a)
    `,
    [timestamps, levels, services, messages, attributes],
  );

  return logs.length;
}

export async function insertLogsCopy(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  if (logs.length === 0) {
    return 0;
  }

  const client = await pool.connect();

  try {
    const copy = client.query(
      copyFrom('COPY logs (timestamp, level, service, message, attributes) FROM STDIN WITH (FORMAT csv)'),
    );
    const payload = `${logs.map(toCsvRow).join('\n')}\n`;
    await pipeline(Readable.from([payload]), copy);
    return logs.length;
  } finally {
    client.release();
  }
}

const MAX_INFLIGHT_WRITES = 2;
let inflightWrites = 0;
const writeWaiters: Array<() => void> = [];

async function withWriteSlot<T>(work: () => Promise<T>): Promise<T> {
  if (inflightWrites >= MAX_INFLIGHT_WRITES) {
    await new Promise<void>((resolve) => {
      writeWaiters.push(resolve);
    });
  }

  inflightWrites += 1;
  try {
    return await work();
  } finally {
    inflightWrites -= 1;
    writeWaiters.shift()?.();
  }
}

/**
 * Production path: parameterized multi-row INSERT, at most two in flight.
 * Eval batches are ~30 logs. A 5s pool checkout timeout was returning HTTP 500
 * (ingest p95 sat at 5.00s). Writes wait in Node instead so GET /logs keeps pool
 * connections and clients get 200s.
 */
export async function insertLogs(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  return withWriteSlot(() => insertLogsMultiRow(pool, logs));
}

function toCsvRow(log: ValidatedLog): string {
  return [
    csvValue(log.timestamp.toISOString()),
    csvValue(log.level),
    csvValue(log.service),
    csvValue(log.message),
    csvValue(JSON.stringify(log.attributes)),
  ].join(',');
}

export function csvValue(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}
