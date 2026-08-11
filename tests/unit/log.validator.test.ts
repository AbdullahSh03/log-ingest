import { describe, expect, it } from 'vitest';
import { validateLog, validateLogBatch } from '../../src/logs/log.validator';

const now = new Date('2026-08-11T17:00:00.000Z');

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

describe('validateLog', () => {
  it('accepts a valid log', () => {
    const result = validateLog(validLog(), now);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.level).toBe('error');
      expect(result.value.service).toBe('checkout');
      expect(result.value.message).toBe('payment declined');
      expect(result.value.timestamp.toISOString()).toBe('2026-07-20T14:32:01.123Z');
      expect(result.value.attributes).toEqual({
        user_id: '42',
        region: 'eu-west',
        retries: 3,
      });
    }
  });

  it('rejects an invalid timestamp', () => {
    expect(validateLog(validLog({ timestamp: 'not-a-date' }), now)).toEqual({
      ok: false,
      reason: 'invalid timestamp',
    });
    expect(validateLog(validLog({ timestamp: '2026-07-20' }), now)).toEqual({
      ok: false,
      reason: 'invalid timestamp',
    });
  });

  it('rejects a future timestamp', () => {
    expect(validateLog(validLog({ timestamp: '2026-08-11T18:00:00.000Z' }), now)).toEqual({
      ok: false,
      reason: 'timestamp is in the future',
    });
  });

  it('rejects an invalid level', () => {
    expect(validateLog(validLog({ level: 'fatal' }), now)).toEqual({
      ok: false,
      reason: 'invalid level',
    });
    expect(validateLog(validLog({ level: 'ERROR' }), now)).toEqual({
      ok: false,
      reason: 'invalid level',
    });
  });

  it('rejects an empty service', () => {
    expect(validateLog(validLog({ service: '' }), now)).toEqual({
      ok: false,
      reason: 'empty service',
    });
    expect(validateLog(validLog({ service: '   ' }), now)).toEqual({
      ok: false,
      reason: 'empty service',
    });
  });

  it('rejects an empty message', () => {
    expect(validateLog(validLog({ message: '' }), now)).toEqual({
      ok: false,
      reason: 'empty message',
    });
    expect(validateLog(validLog({ message: '   ' }), now)).toEqual({
      ok: false,
      reason: 'empty message',
    });
  });

  it('accepts nested attributes', () => {
    const result = validateLog(
      validLog({
        attributes: {
          user: { id: '42', region: 'eu-west' },
          retries: 3,
        },
      }),
      now,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.attributes).toEqual({
        user: { id: '42', region: 'eu-west' },
        retries: 3,
      });
    }
  });

  it('rejects array attributes', () => {
    expect(validateLog(validLog({ attributes: [] }), now)).toEqual({
      ok: false,
      reason: 'attributes must not contain arrays',
    });
    expect(validateLog(validLog({ attributes: { tags: ['checkout'] } }), now)).toEqual({
      ok: false,
      reason: 'attributes must not contain arrays',
    });
  });

  it('rejects invalid attribute values', () => {
    expect(validateLog(validLog({ attributes: 'nope' }), now)).toEqual({
      ok: false,
      reason: 'attributes must be an object',
    });
    expect(validateLog(validLog({ attributes: { '': 'x' } }), now)).toEqual({
      ok: false,
      reason: 'invalid attribute values',
    });
    expect(validateLog(validLog({ attributes: { retries: Number.POSITIVE_INFINITY } }), now)).toEqual(
      {
        ok: false,
        reason: 'invalid attribute values',
      },
    );
  });

  it('rejects a non-object log and missing fields', () => {
    expect(validateLog('checkout', now)).toEqual({ ok: false, reason: 'log must be an object' });
    expect(validateLog({ level: 'info', service: 'auth', message: 'hi' }, now)).toEqual({
      ok: false,
      reason: 'invalid timestamp',
    });
  });

  it('defaults omitted attributes to an empty object', () => {
    const withoutAttributes = {
      timestamp: '2026-07-20T14:32:01.123Z',
      level: 'error',
      service: 'checkout',
      message: 'payment declined',
    };
    const result = validateLog(withoutAttributes, now);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.attributes).toEqual({});
    }
  });

  it('rejects oversized service names and over-nested attributes', () => {
    expect(validateLog(validLog({ service: 'c'.repeat(129) }), now)).toEqual({
      ok: false,
      reason: 'invalid service',
    });

    let nested: Record<string, unknown> = { leaf: 1 };
    for (let depth = 0; depth < 10; depth += 1) {
      nested = { child: nested };
    }
    expect(validateLog(validLog({ attributes: nested }), now)).toEqual({
      ok: false,
      reason: 'invalid attribute values',
    });
  });
});

describe('validateLogBatch', () => {
  it('accepts valid logs and rejects invalid ones by index', () => {
    const logs = [
      validLog(),
      validLog({ timestamp: 'bad' }),
      validLog({ level: 'fatal' }),
      validLog({ service: '' }),
      validLog({ message: 'order created', service: 'orders', level: 'info' }),
    ];

    const result = validateLogBatch(logs, now);

    expect(result.accepted).toHaveLength(2);
    expect(result.rejected).toEqual([
      { index: 1, reason: 'invalid timestamp' },
      { index: 2, reason: 'invalid level' },
      { index: 3, reason: 'empty service' },
    ]);
  });
});
