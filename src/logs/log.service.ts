import type { Pool } from 'pg';
import { insertLogs } from './log.repository';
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
