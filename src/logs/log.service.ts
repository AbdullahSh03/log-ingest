import type { Pool } from 'pg';
import type { LogRow } from '../db/types';
import { findLogs, insertLogs } from './log.repository';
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

export async function queryLogs(pool: Pool, query: LogQuery): Promise<LogRow[]> {
  return findLogs(pool, query);
}
