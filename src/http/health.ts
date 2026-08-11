import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { hasLogsTable, ping } from '../db/pool';

export function registerHealthRoutes(app: FastifyInstance, pool: Pool): void {
  app.get('/health', async (_request, reply) => {
    try {
      await ping(pool);

      if (!(await hasLogsTable(pool))) {
        return reply.code(503).send({ status: 'unavailable' });
      }

      return reply.code(200).send({ status: 'ok' });
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });
}
