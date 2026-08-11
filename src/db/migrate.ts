import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';

const ADVISORY_LOCK_ID = 727_271;

export function defaultMigrationsDir(): string {
  return path.join(process.cwd(), 'migrations');
}

export async function migrate(
  pool: Pool,
  migrationsDir: string = defaultMigrationsDir(),
): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_ID]);
    await ensureMigrationsTable(client);

    const applied = await loadAppliedMigrations(client);
    const files = await listMigrationFiles(migrationsDir);

    for (const file of files) {
      if (applied.has(file)) {
        continue;
      }

      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      await applyMigration(client, file, sql);
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_ID]);
    } finally {
      client.release();
    }
  }
}

async function ensureMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function loadAppliedMigrations(client: PoolClient): Promise<Set<string>> {
  const result = await client.query<{ id: string }>('SELECT id FROM schema_migrations');
  return new Set(result.rows.map((row) => row.id));
}

async function listMigrationFiles(migrationsDir: string): Promise<string[]> {
  const entries = await fs.readdir(migrationsDir);
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

async function applyMigration(client: PoolClient, id: string, sql: string): Promise<void> {
  await client.query('BEGIN');

  try {
    await client.query(sql);
    await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
