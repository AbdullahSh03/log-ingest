import type { Pool } from 'pg';
import { purgeExpiredLogs, type RetentionOptions } from './log.retention';

export type RetentionWorkerConfig = {
  retentionDays: number;
  intervalMs: number;
  batchSize: number;
};

/** Batched DELETE, then VACUUM ANALYZE so ingest can reuse heap space and the planner sees the new size. */
export async function runRetentionPass(pool: Pool, options: RetentionOptions): Promise<number> {
  const deleted = await purgeExpiredLogs(pool, options);

  if (deleted > 0) {
    await pool.query('VACUUM (ANALYZE) logs');
  }

  return deleted;
}

export function startRetentionWorker(
  pool: Pool,
  config: RetentionWorkerConfig,
  log: { info: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void },
): { stop: () => void } {
  let running = false;

  const tick = async () => {
    if (running) {
      return;
    }

    running = true;

    try {
      const deleted = await runRetentionPass(pool, {
        retentionDays: config.retentionDays,
        batchSize: config.batchSize,
      });
      log.info({ deleted, retentionDays: config.retentionDays }, 'retention pass complete');
    } catch (error) {
      log.error({ err: error }, 'retention pass failed');
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, config.intervalMs);

  void tick();

  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}
