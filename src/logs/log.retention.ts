import type { Pool } from 'pg';
import { deleteExpiredLogs } from './log.repository';

export type RetentionOptions = {
  retentionDays: number;
  batchSize: number;
  now?: Date;
};

export function retentionCutoff(retentionDays: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
}

export async function purgeExpiredLogs(pool: Pool, options: RetentionOptions): Promise<number> {
  if (options.retentionDays <= 0) {
    return 0;
  }

  const cutoff = retentionCutoff(options.retentionDays, options.now);
  let deleted = 0;

  for (;;) {
    const batch = await deleteExpiredLogs(pool, cutoff, options.batchSize);
    deleted += batch;

    if (batch < options.batchSize) {
      break;
    }
  }

  return deleted;
}
