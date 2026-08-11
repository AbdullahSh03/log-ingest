import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLogs, startTestApp, stopTestApp } from './helpers';

type Bucket = { timestamp: string; count: number; group?: string };

function validLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: '2026-07-20T14:00:10.000Z',
    level: 'error',
    service: 'checkout',
    message: 'payment declined',
    attributes: {},
    ...overrides,
  };
}

describe('GET /logs/aggregate', () => {
  let app: FastifyInstance;
  let pool: Pool;

  beforeAll(async () => {
    ({ app, pool } = await startTestApp());
  });

  beforeEach(async () => {
    await resetLogs(pool);
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog(),
          validLog({
            timestamp: '2026-07-20T14:00:40.000Z',
            service: 'auth',
            level: 'info',
            message: 'user logged in',
          }),
          validLog({
            timestamp: '2026-07-20T14:04:00.000Z',
            message: 'retry failed',
          }),
          validLog({
            timestamp: '2026-07-20T15:10:00.000Z',
            level: 'warn',
            message: 'slow payment',
          }),
          validLog({
            timestamp: '2026-07-21T09:00:00.000Z',
            service: 'orders',
            level: 'info',
            message: 'order created',
          }),
        ],
      },
    });
  });

  afterAll(async () => {
    await stopTestApp(app, pool);
  });

  it('aggregates by 1m, 5m, 1h, and 1d', async () => {
    const oneMinute = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1m',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T14:05:00.000Z',
      },
    });
    expect(oneMinute.json().buckets).toEqual([
      { timestamp: '2026-07-20T14:00:00.000Z', count: 2 },
      { timestamp: '2026-07-20T14:04:00.000Z', count: 1 },
    ]);

    const fiveMinutes = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '5m',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T15:15:00.000Z',
      },
    });
    expect(fiveMinutes.json().buckets).toEqual([
      { timestamp: '2026-07-20T14:00:00.000Z', count: 3 },
      { timestamp: '2026-07-20T15:10:00.000Z', count: 1 },
    ]);

    const oneHour = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1h',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T16:00:00.000Z',
      },
    });
    expect(oneHour.json().buckets).toEqual([
      { timestamp: '2026-07-20T14:00:00.000Z', count: 3 },
      { timestamp: '2026-07-20T15:00:00.000Z', count: 1 },
    ]);

    const oneDay = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1d',
        since: '2026-07-20T00:00:00.000Z',
        until: '2026-07-22T00:00:00.000Z',
      },
    });
    expect(oneDay.json().buckets).toEqual([
      { timestamp: '2026-07-20T00:00:00.000Z', count: 4 },
      { timestamp: '2026-07-21T00:00:00.000Z', count: 1 },
    ]);
  });

  it('groups by service and level', async () => {
    const byService = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1m',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T14:01:00.000Z',
        group_by: 'service',
      },
    });
    expect(byService.json().buckets).toEqual([
      { timestamp: '2026-07-20T14:00:00.000Z', group: 'auth', count: 1 },
      { timestamp: '2026-07-20T14:00:00.000Z', group: 'checkout', count: 1 },
    ]);

    const byLevel = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1m',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T14:01:00.000Z',
        group_by: 'level',
      },
    });
    expect(byLevel.json().buckets.map((bucket: Bucket) => bucket.group).sort()).toEqual([
      'error',
      'info',
    ]);
  });

  it('returns an empty list when the range has no logs', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1h',
        since: '2026-01-01T00:00:00.000Z',
        until: '2026-01-01T01:00:00.000Z',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ buckets: [] });
  });

  it('rejects invalid bucket, dates, and until before since', async () => {
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/logs/aggregate',
          query: {
            bucket: '10s',
            since: '2026-07-20T14:00:00.000Z',
            until: '2026-07-20T15:00:00.000Z',
          },
        })
      ).json(),
    ).toEqual({ error: 'invalid bucket' });

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/logs/aggregate',
          query: {
            bucket: '1m',
            since: 'nope',
            until: '2026-07-20T15:00:00.000Z',
          },
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/logs/aggregate',
          query: {
            bucket: '1m',
            since: '2026-07-20T15:00:00.000Z',
            until: '2026-07-20T14:00:00.000Z',
          },
        })
      ).json(),
    ).toEqual({ error: 'until must be after since' });
  });
});
