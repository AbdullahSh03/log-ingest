import { describe, expect, it } from 'vitest';
import { retentionCutoff } from '../../src/logs/log.retention';

describe('retentionCutoff', () => {
  it('subtracts whole days from now', () => {
    const now = new Date('2026-08-11T00:00:00.000Z');
    expect(retentionCutoff(30, now).toISOString()).toBe('2026-07-12T00:00:00.000Z');
  });
});
