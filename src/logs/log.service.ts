import type { Pool } from 'pg';
import type { LogRow } from '../db/types';
import { encodeCursor } from './log.cursor';
import type { AggregateQuery } from './log.aggregate';
import { aggregateLogs as findAggregates, findLogs, insertLogs } from './log.repository';
import type { LogQuery } from './log.query';
import { validateLogBatch, type RejectedLog } from './log.validator';

export type IngestResult = {
  accepted: number;
  rejected: RejectedLog[];
};

export async function ingestLogs(
  pool: Pool,
  entries: unknown[],
  now: Date = new Date(),
): Promise<IngestResult> {
  const { accepted, rejected } = validateLogBatch(entries, now);
  const inserted = await insertLogs(pool, accepted);

  return { accepted: inserted, rejected };
}

export type QueryLogsResult = {
  logs: LogRow[];
  nextCursor: string | null;
};

export async function queryLogs(pool: Pool, query: LogQuery): Promise<QueryLogsResult> {
  const rows = await findLogs(pool, { ...query, limit: query.limit + 1 });
  const hasMore = rows.length > query.limit;
  const logs = hasMore ? rows.slice(0, query.limit) : rows;
  const last = logs[logs.length - 1];

  return {
    logs,
    nextCursor: hasMore && last ? encodeCursor({ timestamp: last.timestamp, id: last.id }) : null,
  };
}

export async function aggregateLogs(pool: Pool, query: AggregateQuery) {
  return findAggregates(pool, query);
}
