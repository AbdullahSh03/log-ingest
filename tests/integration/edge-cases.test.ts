import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLogs, startTestApp, stopTestApp } from './helpers';

function validLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: '2026-07-20T14:32:01.123Z',
    level: 'error',
    service: 'checkout',
    message: 'payment declined',
    attributes: { user: { id: '42' } },
    ...overrides,
  };
}

describe('API edge cases', () => {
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

  it('accepts an empty ingest batch', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: { logs: [] },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ accepted: 0, rejected: [] });
  });

  it('filters nested attributes and does not treat LIKE wildcards as wildcards', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog(),
          validLog({
            timestamp: '2026-07-20T14:33:00.000Z',
            message: 'card rejected',
            attributes: { user: { id: '7' } },
          }),
        ],
      },
    });

    const nested = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { 'attr.user.id': '42' },
    });
    expect(nested.json().logs).toHaveLength(1);
    expect(nested.json().logs[0].message).toBe('payment declined');

    const wildcard = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { q: '%' },
    });
    expect(wildcard.json().logs).toHaveLength(0);
  });

  it('rejects invalid dates, inverted ranges, and unknown query keys on GET /logs', async () => {
    const invalidDate = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { since: 'yesterday' },
    });
    expect(invalidDate.statusCode).toBe(400);

    const inverted = await app.inject({
      method: 'GET',
      url: '/logs',
      query: {
        since: '2026-07-20T15:00:00.000Z',
        until: '2026-07-20T14:00:00.000Z',
      },
    });
    expect(inverted.json()).toEqual({ error: 'until must be after since' });

    const unknown = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { page: '2' },
    });
    expect(unknown.statusCode).toBe(400);
  });

  it('applies list filters to aggregation and rejects invalid group_by', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog(),
          validLog({
            timestamp: '2026-07-20T14:32:30.000Z',
            service: 'auth',
            level: 'info',
            message: 'user logged in',
          }),
        ],
      },
    });

    const filtered = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1m',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T15:00:00.000Z',
        service: 'checkout',
      },
    });
    expect(filtered.json().buckets).toEqual([
      { timestamp: '2026-07-20T14:32:00.000Z', count: 1 },
    ]);

    const invalidGroup = await app.inject({
      method: 'GET',
      url: '/logs/aggregate',
      query: {
        bucket: '1m',
        since: '2026-07-20T14:00:00.000Z',
        until: '2026-07-20T15:00:00.000Z',
        group_by: 'message',
      },
    });
    expect(invalidGroup.json()).toEqual({ error: 'invalid group_by' });
  });
});
