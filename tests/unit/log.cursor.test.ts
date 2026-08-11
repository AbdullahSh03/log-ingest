import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../src/logs/log.cursor';
import { parseLogQuery } from '../../src/logs/log.query';
import { buildFindLogsSql } from '../../src/logs/log.repository';

describe('log cursor', () => {
  it('round-trips timestamp and id', () => {
    const encoded = encodeCursor({
      timestamp: new Date('2026-07-20T14:32:01.123Z'),
      id: '42',
    });
    const decoded = decodeCursor(encoded);

    expect(decoded).toEqual({
      ok: true,
      value: {
        timestamp: new Date('2026-07-20T14:32:01.123Z'),
        id: '42',
      },
    });
  });

  it('rejects malformed and invalid cursors', () => {
    expect(decodeCursor('not-a-cursor')).toEqual({ ok: false, reason: 'invalid cursor' });
    expect(decodeCursor(Buffer.from('{"nope":true}', 'utf8').toString('base64url'))).toEqual({
      ok: false,
      reason: 'invalid cursor',
    });
    expect(parseLogQuery({ cursor: '%%%' })).toEqual({ ok: false, reason: 'invalid cursor' });
  });

  it('seeks after the cursor with bound parameters', () => {
    const cursor = {
      timestamp: new Date('2026-07-20T14:32:01.123Z'),
      id: '9',
    };
    const built = buildFindLogsSql({
      attributes: [],
      limit: 2,
      cursor,
    });

    expect(built.text).toMatch(/\(timestamp, id\) < \(\$1, \$2::bigint\)/);
    expect(built.values).toEqual([cursor.timestamp, '9', 2]);
  });
});
