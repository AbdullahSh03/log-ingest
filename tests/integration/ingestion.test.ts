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

describe('POST /logs', () => {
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

  it('stores a valid batch', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: { logs: [validLog(), validLog({ service: 'auth', message: 'user logged in', level: 'info' })] },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ accepted: 2, rejected: [] });

    const stored = await pool.query('SELECT service, message, level FROM logs ORDER BY id');
    expect(stored.rowCount).toBe(2);
    expect(stored.rows.map((row) => row.service)).toEqual(['checkout', 'auth']);
  });

  it('accepts valid logs and rejects invalid ones in the same batch', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog(),
          validLog({ timestamp: 'bad' }),
          validLog({ level: 'fatal' }),
          validLog({ service: '' }),
          validLog({ message: 'order created', service: 'orders', level: 'info' }),
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      accepted: 2,
      rejected: [
        { index: 1, reason: 'invalid timestamp' },
        { index: 2, reason: 'invalid level' },
        { index: 3, reason: 'empty service' },
      ],
    });

    const stored = await pool.query('SELECT service FROM logs ORDER BY id');
    expect(stored.rows.map((row) => row.service)).toEqual(['checkout', 'orders']);
  });

  it('rejects a malformed JSON body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });

    expect(response.statusCode).toBe(400);
    const stored = await pool.query('SELECT count(*)::int AS count FROM logs');
    expect(stored.rows[0]?.count).toBe(0);
  });

  it('rejects a batch larger than 1000', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: { logs: Array.from({ length: 1001 }, () => validLog()) },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'batch too large' });
    const stored = await pool.query('SELECT count(*)::int AS count FROM logs');
    expect(stored.rows[0]?.count).toBe(0);
  });

  it('rejects an invalid batch envelope', async () => {
    const missingLogs = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: { items: [] },
    });
    expect(missingLogs.statusCode).toBe(400);
    expect(missingLogs.json()).toEqual({ error: 'invalid request body' });

    const notAnArray = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: { logs: validLog() },
    });
    expect(notAnArray.statusCode).toBe(400);
  });

  it('stores nothing when every log is invalid', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog({ timestamp: '2099-01-01T00:00:00.000Z' }),
          validLog({ message: '' }),
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      accepted: 0,
      rejected: [
        { index: 0, reason: 'timestamp is in the future' },
        { index: 1, reason: 'empty message' },
      ],
    });

    const stored = await pool.query('SELECT count(*)::int AS count FROM logs');
    expect(stored.rows[0]?.count).toBe(0);
  });

  it('stores nested attributes and rejects array attributes', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog({ attributes: { user: { id: '42' }, retries: 1 } }),
          validLog({ attributes: { tags: ['a'] } }),
        ],
      },
    });

    expect(response.json()).toEqual({
      accepted: 1,
      rejected: [{ index: 1, reason: 'attributes must not contain arrays' }],
    });

    const stored = await pool.query<{ attributes: Record<string, unknown> }>(
      'SELECT attributes FROM logs',
    );
    expect(stored.rows[0]?.attributes).toEqual({ user: { id: '42' }, retries: 1 });
  });
});
