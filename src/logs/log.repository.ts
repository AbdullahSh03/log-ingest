import type { Pool } from 'pg';
import type { ValidatedLog } from './log.validator';

export async function insertLogs(pool: Pool, logs: ValidatedLog[]): Promise<number> {
  if (logs.length === 0) {
    return 0;
  }

  const values: unknown[] = [];
  const placeholders = logs.map((log, index) => {
    const offset = index * 5;
    values.push(
      log.timestamp,
      log.level,
      log.service,
      log.message,
      JSON.stringify(log.attributes),
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}::jsonb)`;
  });

  await pool.query(
    `
      INSERT INTO logs (timestamp, level, service, message, attributes)
      VALUES ${placeholders.join(', ')}
    `,
    values,
  );

  return logs.length;
}
