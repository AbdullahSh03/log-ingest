import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { LogRow } from '../db/types';
import { parseAggregateQuery } from '../logs/log.aggregate';
import { parseLogQuery } from '../logs/log.query';
import { aggregateLogs, ingestLogs, queryLogs } from '../logs/log.service';

const MAX_BATCH_SIZE = 1000;

const ingestBodySchema = z.object({
  logs: z.array(z.unknown()),
});

export function registerLogRoutes(app: FastifyInstance, pool: Pool): void {
  app.post('/logs', async (request, reply) => {
    const parsed = ingestBodySchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid request body' });
    }

    if (parsed.data.logs.length > MAX_BATCH_SIZE) {
      return reply.code(400).send({ error: 'batch too large' });
    }

    try {
      const result = await ingestLogs(pool, parsed.data.logs);
      return reply.code(200).send(result);
    } catch (error) {
      request.log.error(error);
      return reply.code(503).send({ error: 'temporarily unavailable' });
    }
  });

  app.get('/logs/aggregate', async (request, reply) => {
    const parsed = parseAggregateQuery(request.query);

    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.reason });
    }

    const buckets = await aggregateLogs(pool, parsed.value);
    return reply.code(200).send({
      buckets: buckets.map((bucket) => ({
        timestamp: bucket.timestamp.toISOString(),
        count: bucket.count,
        ...(bucket.group !== undefined ? { group: bucket.group } : {}),
      })),
    });
  });

  app.get('/logs', async (request, reply) => {
    const parsed = parseLogQuery(request.query);

    if (!parsed.ok) {
      return reply.code(400).send({ error: parsed.reason });
    }

    const result = await queryLogs(pool, parsed.value);
    return reply.code(200).send({
      logs: result.logs.map(toPublicLog),
      next_cursor: result.nextCursor,
    });
  });
}

function toPublicLog(row: LogRow) {
  return {
    id: Number(row.id),
    timestamp: row.timestamp.toISOString(),
    level: row.level,
    service: row.service,
    message: row.message,
    attributes: row.attributes,
  };
}
