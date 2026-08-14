import Fastify, { type FastifyServerOptions } from 'fastify';
import type { Pool } from 'pg';
import { registerHealthRoutes } from './http/health';
import { registerLogRoutes } from './http/logs';

export function buildApp(pool: Pool, options: FastifyServerOptions = {}) {
  const app = Fastify({
    logger: { level: 'error' },
    disableRequestLogging: true,
    ...options,
  });
  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    if (reply.sent) {
      return;
    }
    return reply.code(503).send({ error: 'temporarily unavailable' });
  });
  registerHealthRoutes(app, pool);
  registerLogRoutes(app, pool);
  return app;
}
