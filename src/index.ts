import { buildApp } from './app';
import { loadConfig } from './config';
import { migrate } from './db/migrate';
import { createPool, ping } from './db/pool';
import { startRetentionWorker } from './logs/retention.worker';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL);

  try {
    await ping(pool);
  } catch (error) {
    console.error('Failed to connect to PostgreSQL', error);
    await pool.end();
    process.exit(1);
  }

  try {
    await migrate(pool);
  } catch (error) {
    console.error('Failed to apply database migrations', error);
    await pool.end();
    process.exit(1);
  }

  const app = buildApp(pool);
  const retention =
    config.RETENTION_DAYS > 0
      ? startRetentionWorker(
          pool,
          {
            retentionDays: config.RETENTION_DAYS,
            intervalMs: config.RETENTION_INTERVAL_MS,
            batchSize: config.RETENTION_BATCH_SIZE,
          },
          app.log,
        )
      : undefined;

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    retention?.stop();
    await app.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
