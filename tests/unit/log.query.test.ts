import { describe, expect, it } from 'vitest';
import { buildFindLogsSql } from '../../src/logs/log.repository';
import { parseLogQuery } from '../../src/logs/log.query';

describe('parseLogQuery', () => {
  it('defaults to limit 100 with no filters', () => {
    expect(parseLogQuery({})).toEqual({
      ok: true,
      value: { attributes: [], limit: 100 },
    });
  });

  it('parses combinable filters', () => {
    const result = parseLogQuery({
      service: 'checkout',
      level: 'error',
      since: '2026-07-20T14:00:00.000Z',
      until: '2026-07-20T15:00:00.000Z',
      q: 'declined',
      'attr.user_id': '42',
      limit: '50',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.service).toBe('checkout');
      expect(result.value.level).toBe('error');
      expect(result.value.q).toBe('declined');
      expect(result.value.limit).toBe(50);
      expect(result.value.attributes).toEqual([{ path: ['user_id'], value: '42' }]);
    }
  });

  it('rejects invalid dates, level, and until before since', () => {
    expect(parseLogQuery({ since: 'yesterday' }).ok).toBe(false);
    expect(parseLogQuery({ level: 'fatal' })).toEqual({ ok: false, reason: 'invalid level' });
    expect(
      parseLogQuery({
        since: '2026-07-20T15:00:00.000Z',
        until: '2026-07-20T14:00:00.000Z',
      }),
    ).toEqual({ ok: false, reason: 'until must be after since' });
  });

  it('rejects unknown parameters and empty search text', () => {
    expect(parseLogQuery({ page: '2' })).toEqual({
      ok: false,
      reason: 'unknown query parameter: page',
    });
    expect(parseLogQuery({ q: '   ' })).toEqual({ ok: false, reason: 'invalid q' });
  });

  it('rejects limit over 1000 and unsafe attribute paths', () => {
    expect(parseLogQuery({ limit: '1001' })).toEqual({ ok: false, reason: 'invalid limit' });
    expect(parseLogQuery({ 'attr.user id': '42' })).toEqual({
      ok: false,
      reason: 'invalid attribute filter',
    });
    expect(parseLogQuery({ "attr.user';drop": '42' }).ok).toBe(false);
  });
});

describe('buildFindLogsSql', () => {
  it('binds user input as parameters instead of interpolating SQL', () => {
    const injection = "checkout'; DROP TABLE logs; --";
    const built = buildFindLogsSql({
      service: injection,
      q: '%_',
      attributes: [{ path: ['user_id'], value: '42' }],
      limit: 10,
    });

    expect(built.text).not.toContain(injection);
    expect(built.text).toMatch(/service = \$1/);
    expect(built.text).toMatch(/message ILIKE \$2/);
    expect(built.values).toEqual([injection, '%\\%\\_%', ['user_id'], '42', 10]);
  });
});
