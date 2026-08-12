-- Phase 12: real query shapes from scripts/bench.ts / the HTTP API.
-- Pipe into psql: docker compose exec -T postgres psql -U logingest -d logingest -f - < scripts/explain-queries.sql

\echo '=== GET /logs?limit=100 ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
ORDER BY timestamp DESC, id DESC
LIMIT 100;

\echo '=== GET /logs?service=checkout&level=debug (hit) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
WHERE service = 'checkout' AND level = 'debug'
ORDER BY timestamp DESC, id DESC
LIMIT 100;

\echo '=== GET /logs?service=checkout&level=error (miss) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
WHERE service = 'checkout' AND level = 'error'
ORDER BY timestamp DESC, id DESC
LIMIT 100;

\echo '=== GET /logs?q=declined&limit=100 ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
WHERE message ILIKE '%declined%' ESCAPE '\'
ORDER BY timestamp DESC, id DESC
LIMIT 100;

\echo '=== GET /logs?attr.user_id=42 ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
WHERE attributes #>> '{user_id}' = '42'
ORDER BY timestamp DESC, id DESC
LIMIT 100;

\echo '=== GET /logs/aggregate?bucket=1m (2-minute window) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT date_bin('1 minute'::interval, timestamp, TIMESTAMPTZ '1970-01-01+00') AS bucket,
       COUNT(*)::int AS count
FROM logs
WHERE timestamp >= TIMESTAMPTZ '2026-07-20T14:00:00.000Z'
  AND timestamp <= TIMESTAMPTZ '2026-07-20T14:02:00.000Z'
GROUP BY bucket
ORDER BY bucket ASC;

\echo '=== GET /logs/aggregate?group_by=service (1-day window) ==='
EXPLAIN (ANALYZE, BUFFERS)
SELECT date_bin('1 hour'::interval, timestamp, TIMESTAMPTZ '1970-01-01+00') AS bucket,
       service::text AS "group",
       COUNT(*)::int AS count
FROM logs
WHERE timestamp >= TIMESTAMPTZ '2026-07-20T00:00:00.000Z'
  AND timestamp <= TIMESTAMPTZ '2026-07-21T00:00:00.000Z'
GROUP BY bucket, service
ORDER BY bucket ASC, "group" ASC;
