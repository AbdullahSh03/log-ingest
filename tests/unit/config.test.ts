import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';

describe('loadConfig', () => {
  it('loads defaults for optional settings', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgresql://logingest:logingest@127.0.0.1:5432/logingest',
    });

    expect(config.PORT).toBe(8080);
    expect(config.RETENTION_DAYS).toBe(30);
    expect(config.RETENTION_BATCH_SIZE).toBe(1000);
  });

  it('fails when DATABASE_URL is missing', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});
