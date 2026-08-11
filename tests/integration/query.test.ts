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
    attributes: {
      user_id: '42',
      region: 'eu-west',
      retries: 3,
    },
    ...overrides,
  };
}

describe('GET /logs', () => {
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
            timestamp: '2026-07-20T14:10:00.000Z',
            service: 'auth',
            level: 'info',
            message: 'user logged in',
            attributes: { user_id: '7' },
          }),
          validLog({
            timestamp: '2026-07-20T14:45:00.000Z',
            service: 'checkout',
            level: 'warn',
            message: 'retrying payment',
            attributes: { user_id: '42', retries: 1 },
          }),
        ],
      },
    });
  });

  afterAll(async () => {
    await stopTestApp(app, pool);
  });

  it('returns logs newest first with no filters', async () => {
    const response = await app.inject({ method: 'GET', url: '/logs' });

    expect(response.statusCode).toBe(200);
    const body = response.json() as { logs: Array<{ service: string; message: string }> };
    expect(body.logs.map((log) => log.message)).toEqual([
      'retrying payment',
      'payment declined',
      'user logged in',
    ]);
  });

  it('filters by service and level together', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { service: 'checkout', level: 'error' },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as { logs: Array<{ service: string; level: string }> };
    expect(body.logs).toHaveLength(1);
    expect(body.logs[0]).toMatchObject({ service: 'checkout', level: 'error' });
  });

  it('filters by time range and message text', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/logs',
      query: {
        since: '2026-07-20T14:30:00.000Z',
        until: '2026-07-20T14:40:00.000Z',
        q: 'declined',
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as { logs: Array<{ message: string }> };
    expect(body.logs.map((log) => log.message)).toEqual(['payment declined']);
  });

  it('filters by attribute and respects limit', async () => {
    const byAttr = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { 'attr.user_id': '42' },
    });
    expect(byAttr.json().logs).toHaveLength(2);

    const limited = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { limit: '1' },
    });
    expect(limited.json().logs).toHaveLength(1);
    expect(limited.json().logs[0].message).toBe('retrying payment');
  });

  it('returns an empty list when nothing matches', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { service: 'notifications' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ logs: [], next_cursor: null });
  });

  it('rejects invalid query parameters', async () => {
    const invalidLevel = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { level: 'fatal' },
    });
    expect(invalidLevel.statusCode).toBe(400);

    const tooMany = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { limit: '1001' },
    });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json()).toEqual({ error: 'invalid limit' });
  });
});
