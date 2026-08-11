import type { Pool } from 'pg';
import type { LogRow } from '../db/types';
import { escapeLikePattern, type LogQuery } from './log.query';
import type { ValidatedLog } from './log.validator';

export async function insertLogs(pool: Pool, logs: ValidatedLog[]): Promise<number> {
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

export async function findLogs(pool: Pool, query: LogQuery): Promise<LogRow[]> {
  const { text, values } = buildFindLogsSql(query);
  const result = await pool.query<LogRow>(text, values);
  return result.rows;
}

export function buildFindLogsSql(query: LogQuery): { text: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (query.service) {
    values.push(query.service);
    conditions.push(`service = $${values.length}`);
  }

  if (query.level) {
    values.push(query.level);
    conditions.push(`level = $${values.length}`);
  }

  if (query.since) {
    values.push(query.since);
    conditions.push(`timestamp >= $${values.length}`);
  }

  if (query.until) {
    values.push(query.until);
    conditions.push(`timestamp <= $${values.length}`);
  }

  if (query.q) {
    values.push(`%${escapeLikePattern(query.q)}%`);
    conditions.push(`message ILIKE $${values.length} ESCAPE '\\'`);
  }

  for (const attribute of query.attributes) {
    values.push(attribute.path);
    const pathPlaceholder = `$${values.length}`;
    values.push(attribute.value);
    conditions.push(`attributes #>> ${pathPlaceholder} = $${values.length}`);
  }

  if (query.cursor) {
    values.push(query.cursor.timestamp);
    const timestampPlaceholder = `$${values.length}`;
    values.push(query.cursor.id);
    conditions.push(
      `(timestamp, id) < (${timestampPlaceholder}, $${values.length}::bigint)`,
    );
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  values.push(query.limit);

  return {
    text: `
      SELECT id, timestamp, level, service, message, attributes, created_at
      FROM logs
      ${where}
      ORDER BY timestamp DESC, id DESC
      LIMIT $${values.length}
    `,
    values,
  };
}
