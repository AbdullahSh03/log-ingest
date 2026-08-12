# log-ingest

A small PostgreSQL-backed log service: ingest structured logs, filter them, page with a cursor, aggregate by time bucket, and expire old rows in the background.

Built correct first, then made fast only where measurements required it. No Redis, Kafka, or extra infrastructure.

Design decisions: [`docs/DESIGN.md`](docs/DESIGN.md). Phase history: [`docs/ROADMAP.md`](docs/ROADMAP.md). Numbers: [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md). Five-minute demo: [`docs/DEMO.md`](docs/DEMO.md).

## Quick start

Needs Docker Desktop and Node 22+.

```bash
docker compose up --build
```

Wait until the app is healthy, then:

```bash
curl -s http://127.0.0.1:8080/health
# {"status":"ok"}
```

`/health` is 200 only after `SELECT 1` succeeds **and** `public.logs` exists. The process migrates on startup and will not listen if Postgres is down.

### Ingest

```bash
curl -s http://127.0.0.1:8080/logs \
  -H 'content-type: application/json' \
  -d '{
    "logs": [{
      "timestamp": "2026-07-20T14:32:01.123Z",
      "level": "error",
      "service": "checkout",
      "message": "payment declined",
      "attributes": { "user_id": "42", "user": { "id": "42" }, "retries": 3 }
    }]
  }'
```

```json
{ "accepted": 1, "rejected": [] }
```

### Query, cursor, aggregate

```bash
curl -s 'http://127.0.0.1:8080/logs?service=checkout&level=error&limit=100'
curl -s 'http://127.0.0.1:8080/logs?q=declined&attr.user_id=42'
curl -s 'http://127.0.0.1:8080/logs?limit=100&cursor=CURSOR'
curl -s 'http://127.0.0.1:8080/logs/aggregate?bucket=1m&since=2026-07-20T14:00:00.000Z&until=2026-07-20T15:00:00.000Z&group_by=service'
```

## Architecture

```text
HTTP controller  →  service  →  repository  →  PostgreSQL
     Zod parse         use case        parameterized SQL / COPY
```

- Controllers never concatenate user input into SQL.
- One Node process: Fastify + a `pg` pool + a retention timer.
- Migrations are plain SQL in `migrations/`, applied under an advisory lock via `schema_migrations`.

| Piece | Choice |
| --- | --- |
| HTTP | Fastify 5 |
| DB | PostgreSQL 16 |
| Access | `pg` + bound parameters; ingest uses `COPY` |
| Validation | Zod |
| Tests | Vitest (unit + integration) |
| Run | Docker Compose |
| CI | GitHub Actions |

## Schema

Single table `logs`. `id` is `BIGINT GENERATED ALWAYS AS IDENTITY` (cheaper than UUID at ingest, stable cursor tie-break). `timestamp` is event time; `created_at` is insert time.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `BIGINT` identity PK | |
| `timestamp` | `TIMESTAMPTZ` | event time; must include a timezone; not in the future |
| `level` | enum `debug\|info\|warn\|error` | |
| `service` | `TEXT` | non-empty |
| `message` | `TEXT` | non-empty |
| `attributes` | `JSONB` | object only; default `{}` |
| `created_at` | `TIMESTAMPTZ` | `now()` |

## Indexes

Added only after `EXPLAIN ANALYZE` of the real HTTP shapes (`scripts/explain-queries.sql`).

| Index | On | Why |
| --- | --- | --- |
| `logs_timestamp_id_idx` | `(timestamp DESC, id DESC)` | default list, cursors, selective `q` / `attr.*` walks |
| `logs_service_level_timestamp_id_idx` | `(service, level, timestamp DESC, id DESC)` | `service`+`level` list; service-only via leftmost prefix |

**Not added** (measured, then rejected):

- GIN on `attributes` — `#>>` cannot use it. Rewriting to `@>` would change number/bool equality.
- `pg_trgm` on `message` — `q=declined` already finishes in ~0.5 ms by walking newest rows.
- Extra aggregate indexes — the bench window contains the whole table; a seq scan is correct.

The service+level index costs ingest (COPY 1M: 57k/s → 48k/s) and is still worth it: a miss query went from 317 ms to 0.12 ms.

## JSONB attributes

`attributes` is a JSON object so callers can add keys without migrations. Nested objects are allowed. Arrays are rejected at any depth.

Query filter `attr.<path>` is a **text** lookup: `attributes #>> '{path}' = $value`. Nested paths work (`attr.user.id=42`). That keeps string `"42"` and number `42` matching the same query parameter, which is why the predicate was not switched to `@>` for a GIN index.

## Ingest

`POST /logs` body: `{ "logs": [ ... ] }`.

- Envelope errors (missing `logs`, not an array, more than 1000 entries, malformed JSON) → **400**, nothing stored.
- Each entry is validated on its own. A mixed batch stores the valid rows and returns `{ index, reason }` for the rest.
- Valid rows are written with `COPY ... FROM STDIN` (CSV). One-by-one `INSERT` was ~146/s; multi-row `INSERT` is close at batch 500 but loses at 1000 and cannot bind a huge statement.

## Query and cursors

`GET /logs` is newest first: `ORDER BY timestamp DESC, id DESC`.

Filters are combinable and always bound:

| Param | Meaning |
| --- | --- |
| `service`, `level` | exact match |
| `since`, `until` | ISO-8601 with timezone |
| `q` | case-insensitive message contains; `%` and `_` are escaped |
| `attr.<path>` | JSONB text equality |
| `limit` | default 100, max 1000 |
| `cursor` | opaque base64url `{ timestamp, id }` |

Seek: `(timestamp, id) < (cursor_ts, cursor_id)`. The repository fetches `limit + 1` to set `next_cursor` (null on the last page). Duplicate timestamps cannot skip or repeat rows. Unknown query keys are rejected.

## Aggregation

`GET /logs/aggregate` requires `bucket` (`1m` \| `5m` \| `1h` \| `1d`), `since`, and `until`. Optional `group_by=service|level`. The same list filters apply.

Buckets use PostgreSQL `date_bin` with a whitelist interval (not a concatenated string). Empty windows return `{ "buckets": [] }`.

## Retention

A background worker starts after listen. It is not on the request path.

| Env | Default | Role |
| --- | --- | --- |
| `RETENTION_DAYS` | `30` | `0` disables the worker |
| `RETENTION_INTERVAL_MS` | `3600000` | time between passes |
| `RETENTION_BATCH_SIZE` | `1000` | keep at 1000; 5000+ seq-scans |
| `PORT` | `8080` | |
| `DATABASE_URL` | required | |
| `NODE_ENV` | `development` | |

Each pass deletes `timestamp < now - RETENTION_DAYS` in `LIMIT` batches, then `VACUUM (ANALYZE) logs` if anything was deleted (`ShareUpdateExclusiveLock`, compatible with `COPY`).

Range partitioning was measured and **not** adopted: concurrent DELETE cut COPY by ~18% with zero deadlocks. A partitioned PK would have to include `timestamp`.

## Measurements

Host: Windows 10, Docker Desktop, **uncapped** CPU/RAM. Optimistic vs a 1 CPU / 1 GB eval box. Full tables in [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md).

| What | Result |
| --- | --- |
| HTTP ingest 1M (Phase 10, pre-index) | ~62k logs/s |
| COPY vs multi-row at batch 1000 | 59k/s vs 53k/s — **COPY wins** |
| `service+level` HTTP p95 at 1M | 543 ms → **23 ms** after the composite index |
| COPY while deleting 500k expired | 59k/s → 49k/s, 0 deadlocks |
| Final load seed 1M | **41.7k /s**, 0 errors |
| Final load sustained ~15k/s + queries | **14.5k /s**, 0 errors; list p95 ≤ 8 ms |
| Postgres RSS at 1.4M (after final load) | ~554 MiB |

Reproduce:

```bash
docker compose up -d
docker compose exec -T postgres psql -U logingest -d logingest -c "TRUNCATE logs RESTART IDENTITY;"
npx tsx scripts/bench.ts 1000000
npx tsx scripts/bench.ts 1000000 --skip-ingest
npx tsx scripts/bench-insert.ts 100000 1000 --skip-one
npx tsx scripts/bench-retention.ts 500000 200000 1000
npx tsx scripts/final-load.ts
```

## Trade-offs

- **One table, two btree indexes.** Enough for list + service/level. Attribute filters and wide aggregates still scan; that is accepted at 1M rows.
- **`#>>` over `@>`.** Correct typed JSON equality from query strings; cannot use GIN.
- **`COPY` over INSERT.** Faster at the API max of 1000; one-by-one is unusable.
- **Batched DELETE over partitions.** Simpler PK and worker; FSM reuse instead of `DROP PARTITION` reclaiming disk immediately.
- **No queue, cache, or extra datastore.** Measurements never required them.

## Limits

- Max ingest batch: **1000**
- Max query `limit`: **1000**
- Timestamps must be ISO-8601 with a timezone and not in the future
- `attributes` must be an object; no arrays
- Retention batch size max: **10000** (default 1000 on purpose)
- Numbers above are from an uncapped laptop Docker, not a 1 CPU / 1 GB box

## Develop

```bash
cp .env.example .env          # compose already sets env for the app container
docker compose up -d postgres
npm install
npm run dev                   # needs DATABASE_URL to localhost:5432
npm test                      # 58 tests; integration needs Postgres
npm run test:unit
npm run test:integration
npm run lint && npm run typecheck && npm run build
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit, integration (Postgres 16), build, and a Compose smoke test (`/health` + ingest + query).
