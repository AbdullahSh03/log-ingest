import Fastify, { type FastifyServerOptions } from 'fastify';
import type { Pool } from 'pg';
import { registerHealthRoutes } from './http/health';
import { registerLogRoutes } from './http/logs';

export function buildApp(pool: Pool, options: FastifyServerOptions = {}) {
  const app = Fastify({ logger: true, ...options });
  registerHealthRoutes(app, pool);
  registerLogRoutes(app, pool);
  return app;
}
