-- Phase 13: one retention batch. Same SQL as deleteExpiredLogs.
-- docker compose exec -T postgres psql -U logingest -d logingest -f - < scripts/explain-retention.sql

EXPLAIN (ANALYZE, BUFFERS)
DELETE FROM logs
WHERE id IN (
  SELECT id
  FROM logs
  WHERE timestamp < TIMESTAMPTZ '2026-07-12T00:00:00Z'
  ORDER BY timestamp ASC, id ASC
  LIMIT 1000
);
