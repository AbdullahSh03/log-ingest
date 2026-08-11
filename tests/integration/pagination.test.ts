import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLogs, startTestApp, stopTestApp } from './helpers';

type PublicLog = { id: string; timestamp: string; message: string };

function validLog(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: '2026-07-20T14:32:01.123Z',
    level: 'info',
    service: 'orders',
    message: 'order created',
    attributes: {},
    ...overrides,
  };
}

describe('GET /logs cursor pagination', () => {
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

  it('walks first, second, and last pages without duplicates', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog({ timestamp: '2026-07-20T14:00:00.000Z', message: 'one' }),
          validLog({ timestamp: '2026-07-20T14:01:00.000Z', message: 'two' }),
          validLog({ timestamp: '2026-07-20T14:02:00.000Z', message: 'three' }),
          validLog({ timestamp: '2026-07-20T14:03:00.000Z', message: 'four' }),
          validLog({ timestamp: '2026-07-20T14:04:00.000Z', message: 'five' }),
        ],
      },
    });

    const first = await app.inject({ method: 'GET', url: '/logs', query: { limit: '2' } });
    const firstBody = first.json() as { logs: PublicLog[]; next_cursor: string };
    expect(firstBody.logs.map((log) => log.message)).toEqual(['five', 'four']);
    expect(firstBody.next_cursor).toEqual(expect.any(String));

    const second = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { limit: '2', cursor: firstBody.next_cursor },
    });
    const secondBody = second.json() as { logs: PublicLog[]; next_cursor: string };
    expect(secondBody.logs.map((log) => log.message)).toEqual(['three', 'two']);
    expect(secondBody.next_cursor).toEqual(expect.any(String));

    const last = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { limit: '2', cursor: secondBody.next_cursor },
    });
    const lastBody = last.json() as { logs: PublicLog[]; next_cursor: string | null };
    expect(lastBody.logs.map((log) => log.message)).toEqual(['one']);
    expect(lastBody.next_cursor).toBeNull();

    const seen = [...firstBody.logs, ...secondBody.logs, ...lastBody.logs].map((log) => log.id);
    expect(new Set(seen).size).toBe(5);
  });

  it('does not skip or repeat rows that share a timestamp', async () => {
    await app.inject({
      method: 'POST',
      url: '/logs',
      payload: {
        logs: [
          validLog({ timestamp: '2026-07-20T14:32:01.123Z', message: 'a' }),
          validLog({ timestamp: '2026-07-20T14:32:01.123Z', message: 'b' }),
          validLog({ timestamp: '2026-07-20T14:32:01.123Z', message: 'c' }),
        ],
      },
    });

    const first = await app.inject({ method: 'GET', url: '/logs', query: { limit: '2' } });
    const firstBody = first.json() as { logs: PublicLog[]; next_cursor: string };
    expect(firstBody.logs).toHaveLength(2);
    expect(firstBody.logs.every((log) => log.timestamp === '2026-07-20T14:32:01.123Z')).toBe(true);

    const second = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { limit: '2', cursor: firstBody.next_cursor },
    });
    const secondBody = second.json() as { logs: PublicLog[]; next_cursor: null };
    expect(secondBody.logs).toHaveLength(1);
    expect(secondBody.next_cursor).toBeNull();

    const ids = [...firstBody.logs, ...secondBody.logs].map((log) => log.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('rejects invalid and malformed cursors', async () => {
    const malformed = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { cursor: 'not-a-cursor' },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: 'invalid cursor' });

    const invalid = await app.inject({
      method: 'GET',
      url: '/logs',
      query: { cursor: Buffer.from('{"t":"nope","i":"1"}', 'utf8').toString('base64url') },
    });
    expect(invalid.statusCode).toBe(400);
  });
});
