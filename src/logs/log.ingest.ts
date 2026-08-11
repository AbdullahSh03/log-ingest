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

/** Production path: COPY won the Phase 11 measurement at API batch sizes. */
export async function insertLogs(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  return insertLogsCopy(pool, logs);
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
