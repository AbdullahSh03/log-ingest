import { describe, expect, it } from 'vitest';
import { csvValue } from '../../src/logs/log.ingest';

describe('csvValue', () => {
  it('quotes values and escapes embedded quotes', () => {
    expect(csvValue('plain')).toBe('"plain"');
    expect(csvValue('say "hi"')).toBe('"say ""hi"""');
    expect(csvValue('{"user_id":"42"}')).toBe('"{""user_id"":""42""}"');
  });
});
