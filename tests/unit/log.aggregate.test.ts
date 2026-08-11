import { describe, expect, it } from 'vitest';
import { parseAggregateQuery } from '../../src/logs/log.aggregate';
import { buildAggregateLogsSql } from '../../src/logs/log.repository';

describe('parseAggregateQuery', () => {
  const range = {
    since: '2026-07-20T14:00:00.000Z',
    until: '2026-07-20T15:00:00.000Z',
    bucket: '1m',
  };

  it('requires bucket, since, and until', () => {
    expect(parseAggregateQuery({ since: range.since, until: range.until })).toEqual({
      ok: false,
      reason: 'invalid bucket',
    });
    expect(parseAggregateQuery({ bucket: '1m', until: range.until })).toEqual({
      ok: false,
      reason: 'since and until are required',
    });
  });

  it('rejects invalid bucket, dates, and until before since', () => {
    expect(parseAggregateQuery({ ...range, bucket: '10s' })).toEqual({
      ok: false,
      reason: 'invalid bucket',
    });
    expect(parseAggregateQuery({ ...range, since: 'yesterday' })).toEqual({
      ok: false,
      reason: 'invalid since',
    });
    expect(
      parseAggregateQuery({
        bucket: '1m',
        since: '2026-07-20T15:00:00.000Z',
        until: '2026-07-20T14:00:00.000Z',
      }),
    ).toEqual({ ok: false, reason: 'until must be after since' });
  });

  it('accepts group_by service or level', () => {
    const result = parseAggregateQuery({ ...range, group_by: 'service' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.groupBy).toBe('service');
      expect(result.value.bucket).toBe('1m');
    }
  });
});

describe('buildAggregateLogsSql', () => {
  it('binds the interval and filters as parameters', () => {
    const built = buildAggregateLogsSql({
      bucket: '5m',
      since: new Date('2026-07-20T14:00:00.000Z'),
      until: new Date('2026-07-20T15:00:00.000Z'),
      service: "checkout'; DROP TABLE logs; --",
      attributes: [],
    });

    expect(built.text).toMatch(/date_bin\(\$\d+::interval/);
    expect(built.text).not.toContain('DROP TABLE');
    expect(built.values).toContain('5 minutes');
    expect(built.values).toContain("checkout'; DROP TABLE logs; --");
  });
});
