import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app';
import { migrate } from '../../src/db/migrate';
import { createPool } from '../../src/db/pool';

const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://logingest:logingest@127.0.0.1:5432/logingest';

export async function startTestApp(): Promise<{ app: FastifyInstance; pool: Pool }> {
  const pool = createPool(TEST_DATABASE_URL);

  try {
    await migrate(pool);
  } catch (error) {
    await pool.end();
    throw new Error(
      'Integration tests need PostgreSQL. Start it with docker compose up -d postgres.',
      { cause: error },
    );
  }

  const app = buildApp(pool, { logger: false });
  await app.ready();
  return { app, pool };
}

export async function resetLogs(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE logs RESTART IDENTITY');
}

export async function stopTestApp(app: FastifyInstance, pool: Pool): Promise<void> {
  await app.close();
  await pool.end();
}
