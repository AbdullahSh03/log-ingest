import { Pool } from 'pg';

export function createPool(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 8,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export async function ping(pool: Pool): Promise<void> {
  await pool.query('SELECT 1');
}

export async function hasLogsTable(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ exists: boolean }>(
    `SELECT to_regclass('public.logs') IS NOT NULL AS exists`,
  );

  return result.rows[0]?.exists === true;
}
