import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeExpiredLogs } from '../../src/logs/log.retention';
import { runRetentionPass } from '../../src/logs/retention.worker';
import { resetLogs, startTestApp, stopTestApp } from './helpers';

function validLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: '2026-07-20T14:00:00.000Z',
    level: 'info',
    service: 'orders',
    message: 'keep me',
    attributes: {},
    ...overrides,
  };
}

describe('log retention', () => {
  let app: FastifyInstance;
  let pool: Pool;

  beforeAll(async () => {
    ({ app, pool } = await startTestApp());
  });

  beforeEach(async () => {
    await resetLogs(pool);
  });

  afterAll(async () => {
    await stopTestApp(app, pool);
  });

  it('deletes expired logs in batches and keeps recent ones', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog({ timestamp: '2026-06-01T00:00:00.000Z', message: 'old-a' }),
          validLog({ timestamp: '2026-06-02T00:00:00.000Z', message: 'old-b' }),
          validLog({ timestamp: '2026-06-03T00:00:00.000Z', message: 'old-c' }),
          validLog({ timestamp: '2026-07-20T14:00:00.000Z', message: 'keep me' }),
        ],
      },
    });

    const deleted = await purgeExpiredLogs(pool, {
      retentionDays: 30,
      batchSize: 2,
      now: new Date('2026-08-11T00:00:00.000Z'),
    });

    expect(deleted).toBe(3);

    const remaining = await app.inject({ method: 'GET', url: '/logs' });
    expect(remaining.json().logs.map((log: { message: string }) => log.message)).toEqual([
      'keep me',
    ]);
  });

  it('vacuums after a pass so deleted rows do not stay as dead tuples', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog({ timestamp: '2026-06-01T00:00:00.000Z', message: 'old' }),
          validLog({ timestamp: '2026-07-20T14:00:00.000Z', message: 'keep me' }),
        ],
      },
    });

    const deleted = await runRetentionPass(pool, {
      retentionDays: 30,
      batchSize: 100,
      now: new Date('2026-08-11T00:00:00.000Z'),
    });

    expect(deleted).toBe(1);

    const stats = await pool.query<{ n_dead_tup: string }>(
      `SELECT n_dead_tup::text FROM pg_stat_user_tables WHERE relname = 'logs'`,
    );
    expect(Number(stats.rows[0]?.n_dead_tup)).toBe(0);
  });

  it('does nothing when retention is disabled', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: { logs: [validLog({ timestamp: '2026-06-01T00:00:00.000Z', message: 'old' })] },
    });

    const deleted = await purgeExpiredLogs(pool, {
      retentionDays: 0,
      batchSize: 100,
      now: new Date('2026-08-11T00:00:00.000Z'),
    });

    expect(deleted).toBe(0);
    const remaining = await app.inject({ method: 'GET', url: '/logs' });
    expect(remaining.json().logs).toHaveLength(1);
  });
});
