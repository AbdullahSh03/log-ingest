import type { Pool } from 'pg';
import type { LogRow } from '../db/types';
import {
  BUCKET_INTERVALS,
  type AggregateBucket,
  type AggregateQuery,
} from './log.aggregate';
import { escapeLikePattern, type AttributeFilter, type LogQuery } from './log.query';
import type { ValidatedLog } from './log.validator';

type FilterableQuery = {
  service?: string;
  level?: string;
  since?: Date;
  until?: Date;
  q?: string;
  attributes: AttributeFilter[];
};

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

export async function aggregateLogs(pool: Pool, query: AggregateQuery): Promise<AggregateBucket[]> {
  const { text, values } = buildAggregateLogsSql(query);
  const result = await pool.query<{ bucket: Date; count: number; group?: string }>(text, values);

  return result.rows.map((row) => ({
    timestamp: row.bucket,
    count: Number(row.count),
    ...(row.group !== undefined ? { group: row.group } : {}),
  }));
}

export function buildAggregateLogsSql(query: AggregateQuery): { text: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  appendFilterConditions(query, conditions, values);

  values.push(BUCKET_INTERVALS[query.bucket]);
  const bucketExpr = `date_bin($${values.length}::interval, timestamp, TIMESTAMPTZ '1970-01-01+00')`;

  const groupColumn = query.groupBy === 'service' ? 'service' : query.groupBy === 'level' ? 'level' : null;
  const groupSelect = groupColumn ? `, ${groupColumn}::text AS "group"` : '';
  const groupBy = groupColumn ? `GROUP BY bucket, ${groupColumn}` : 'GROUP BY bucket';
  const orderBy = groupColumn ? 'ORDER BY bucket ASC, "group" ASC' : 'ORDER BY bucket ASC';
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  return {
    text: `
      SELECT ${bucketExpr} AS bucket${groupSelect}, COUNT(*)::int AS count
      FROM logs
      ${where}
      ${groupBy}
      ${orderBy}
    `,
    values,
  };
}

export function buildFindLogsSql(query: LogQuery): { text: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  appendFilterConditions(query, conditions, values);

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

function appendFilterConditions(
  query: FilterableQuery,
  conditions: string[],
  values: unknown[],
): void {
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
}

export async function deleteExpiredLogs(
  pool: Pool,
  cutoff: Date,
  batchSize: number,
): Promise<number> {
  const result = await pool.query(
    `
      DELETE FROM logs
      WHERE id IN (
        SELECT id
        FROM logs
        WHERE timestamp < $1
        ORDER BY timestamp ASC, id ASC
        LIMIT $2
      )
    `,
    [cutoff, batchSize],
  );

  return result.rowCount ?? 0;
}
