import Fastify from 'fastify';
import type { Pool } from 'pg';
import { registerHealthRoutes } from './http/health';

export function buildApp(pool: Pool) {
  const app = Fastify({ logger: true });
  registerHealthRoutes(app, pool);
  return app;
}
