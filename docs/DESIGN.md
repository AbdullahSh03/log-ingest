# Design decisions

These choices are frozen for the project. Do not reopen them unless a later phase produces measured evidence that they must change.

## Stack

| Concern | Choice |
| --- | --- |
| Language | TypeScript |
| HTTP | Fastify |
| Database | PostgreSQL (source of truth) |
| DB access | `pg` + parameterized SQL |
| Validation | Zod |
| Testing | Vitest |
| Container | Docker Compose |
| CI | GitHub Actions |

Do **not** introduce Redis, Kafka, RabbitMQ, Kubernetes, or other infrastructure until Phase 10+ and only if measurements require it.

## Application layers

```text
HTTP Controller
      ↓
Service
      ↓
Repository
      ↓
PostgreSQL
```

HTTP handlers parse and validate input. Services own use cases. Repositories own SQL. Controllers never concatenate user input into SQL strings.

## Data decisions

- **Attributes** → PostgreSQL `JSONB` (arbitrary keys without schema changes). Top-level value must be a JSON object; nested objects are allowed.
- **Pagination** → opaque cursor of `timestamp` + `id`, ordered `timestamp DESC, id DESC`. SQL seek: `(timestamp, id) < (cursor_ts, cursor_id)`. Fetch `limit + 1` to decide `next_cursor`.
- **Retention** → background worker, not request-path deletes. Cutoff is event `timestamp` older than `RETENTION_DAYS`. Deletes run in batches (`RETENTION_BATCH_SIZE`) on `RETENTION_INTERVAL_MS`. `RETENTION_DAYS=0` disables the worker. After a pass that deleted rows, the worker runs `VACUUM (ANALYZE)` so new ingest can reuse heap space. Partitioning was measured in Phase 13 and rejected.

## Schema

`logs` is a single table. `id` is `BIGINT GENERATED ALWAYS AS IDENTITY` (cheaper than UUID at ingest, stable cursor tie-break). `timestamp` is event time (`TIMESTAMPTZ`); `created_at` is insert time.

`level` is a PostgreSQL enum (`debug | info | warn | error`). `service` and `message` are non-empty `TEXT`.

Indexes (Phase 12, added only with `EXPLAIN ANALYZE` evidence):

- `logs_timestamp_id_idx` on `(timestamp DESC, id DESC)` — default listing, cursors, and selective `q` / attribute walks
- `logs_service_level_timestamp_id_idx` on `(service, level, timestamp DESC, id DESC)` — `service`+`level` list (and service-only via leftmost prefix)

Rejected after measuring: GIN on `attributes` (`#>>` cannot use it; `@>` would change number/bool equality), `pg_trgm` on `message` (`q` already stops after a few hundred newest rows), extra aggregate indexes (the bench window contains the whole table, so a seq scan is correct).

Migrations are plain SQL files in `migrations/`, applied automatically at process start via `schema_migrations`. `/health` is 200 only after PostgreSQL is reachable **and** `public.logs` exists.

## Validation

Each log is validated independently. A mixed batch keeps the valid entries and records `{ index, reason }` for the rest.

- `timestamp` must be ISO-8601 with a timezone and must not be in the future
- `level` must be `debug`, `info`, `warn`, or `error`
- `service` and `message` must be non-empty after trim
- `attributes` is an optional JSON object; nested objects are allowed
- Attribute values may be string, number, boolean, null, or nested object
- Arrays are rejected (top-level `attributes` or any nested value)

## Query

`GET /logs` lists stored logs, newest first (`timestamp DESC, id DESC`).

Filters are freely combinable and always bound as SQL parameters:

- `service`, `level`
- `since`, `until` (ISO-8601 with timezone)
- `q` (case-insensitive message contains; `%` / `_` are escaped)
- `attr.<path>` (JSONB text lookup, including nested paths like `attr.user.id`)
- `limit` (default 100, max 1000)

`cursor` is an opaque base64url bookmark. Unknown query keys are rejected.

Response: `{ "logs": [...], "next_cursor": string | null }`.

## Aggregation

`GET /logs/aggregate` requires `bucket` (`1m` | `5m` | `1h` | `1d`), `since`, and `until`. Optional `group_by=service|level`. The same list filters (`service`, `level`, `q`, `attr.*`) apply.

Buckets use PostgreSQL `date_bin` with a whitelist interval. Empty windows return `{ "buckets": [] }`. Grouped rows include `group`.

## Retention

The HTTP process starts a background timer after the server is listening. Each pass deletes rows with `timestamp < now - RETENTION_DAYS` in `LIMIT` batches so a single statement does not lock the whole table. Ingestion and query paths never trigger deletes. A pass that deleted rows finishes with `VACUUM (ANALYZE) logs` (ShareUpdateExclusiveLock — compatible with `COPY`). Range partitioning was not adopted: concurrent batched `DELETE` cut COPY by ~18% with zero deadlocks, still well above 15k/s.

## Ingestion

`POST /logs` accepts `{ "logs": [ ... ] }`.

- Top-level body errors (missing `logs`, not an array, more than 1000 entries, malformed JSON) return **400** and store nothing
- Each entry is validated independently
- Valid rows are written with a 5-parameter `UNNEST` `INSERT` (the evaluation load generator sends ~30-log HTTP batches; `COPY` setup cost and a held connection starved reads). `COPY` remains for large-batch benches. One-by-one `INSERT` was ~200× slower and is not used.
- Response: `{ "accepted": number, "rejected": [{ "index", "reason" }] }`

Measured Phase 10 numbers live in [`BENCHMARKS.md`](BENCHMARKS.md). Do not treat them as the 1 CPU / 1 GB evaluation box.

Phase status, goals, and commits live in [`ROADMAP.md`](ROADMAP.md). Update that file when a phase closes.
