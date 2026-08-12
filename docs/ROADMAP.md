# Build roadmap

Correct first, then fast. Do not start a later phase until the current one is done and this file is updated.

## How to close a phase

1. Finish the work and tests for that phase only.
2. Update this file: status, what shipped, commit(s).
3. Commit the phase (and this roadmap update) with the message listed below.
4. Stop. Do not pull the next phase into the same change.

---

## Phase 0 — Freeze the design

**Status:** done

Frozen in [`DESIGN.md`](DESIGN.md):

- TypeScript, Fastify, PostgreSQL, `pg` + parameterized SQL, Zod, Vitest, Docker Compose, GitHub Actions
- Layers: HTTP controller → service → repository → PostgreSQL
- Attributes → JSONB; pagination → timestamp + id; retention → background worker
- No Redis, Kafka, RabbitMQ, or Kubernetes until Phase 10+ and only with measurements

---

## Phase 1 — Create the project

**Status:** done  
**Commit:** `9903024` `feat: initialize TypeScript service with Docker Compose`

**Goal:** `docker compose up` then `GET /health` returns 200 after PostgreSQL is reachable.

**Shipped:**

- Fastify app, Zod env config, `pg` pool
- Compose: app `:8080`, Postgres `:5432`
- `/health` pings the database (`SELECT 1`)
- App does not listen if Postgres is down

---

## Phase 2 — Database schema

**Status:** done  
**Commit:** `348bb99` `feat: add logs schema and database migrations`

**Goal:** `logs` table exists; migrations run automatically on startup; `/health` is 200 only after the schema is applied.

**Shipped:**

- SQL migrations in `migrations/`, runner in `src/db/migrate.ts`
- `logs` table: `id`, `timestamp`, `level`, `service`, `message`, `attributes` (JSONB), `created_at`
- Constraints: enum level, non-empty service/message, attributes must be a JSON object
- Initial index: `(timestamp DESC, id DESC)`
- Startup: connect → migrate → listen

---

## Phase 3 — Log validation

**Status:** done  
**Commits:**

- `16cc1c0` `feat: add structured log validation`
- `3137786` `test: cover log validation edge cases`

**Goal:** Validate each log independently. A mixed batch keeps valid entries and records `{ index, reason }` for invalid ones.

**Shipped:**

- `src/logs/log.validator.ts` + Vitest coverage
- Rejects invalid/future timestamps, invalid level, empty service/message, array attributes, invalid attribute values
- Accepts nested attribute objects

---

## Phase 4 — POST /logs

**Status:** done  
**Commits:**

- `aa29109` `feat: implement log ingestion endpoint`
- `3363191` `test: add ingestion integration tests`

**Goal:** Ingest a batch. Validate the body, validate each log, store only valid rows, return accepted/rejected.

**Shipped:**

- `POST /logs` → controller → service → repository
- Per-entry validation; mixed batches keep valid rows
- Parameterized multi-row `INSERT` (not `COPY`)
- Integration tests: valid batch, mixed batch, malformed JSON, invalid envelope, all-invalid, nested/array attributes, batch size 1000

---

## Phase 5 — GET /logs

**Status:** done  
**Commits:**

- `0f6b4d9` `feat: implement log query endpoint`
- `0b79397` `feat: add combinable log filters`

**Goal:** List logs with freely combinable filters. Query building stays out of the HTTP handler. Parameterized SQL only.

**Shipped:**

- `GET /logs` newest first (`timestamp DESC, id DESC`)
- Filters: `service`, `level`, `since`, `until`, `q`, `attr.*`, `limit` (default 100, max 1000)
- SQL injection covered by bound parameters; `LIKE` wildcards escaped
- Cursor left for Phase 6

---

## Phase 6 — Cursor pagination

**Status:** done  
**Commits:**

- `6f2daa4` `feat: add cursor-based log pagination`
- `bb9a4af` `test: cover pagination edge cases`

**Goal:** `limit` + `cursor`. Sort `timestamp DESC, id DESC`. Same timestamp must not duplicate or skip rows.

**Shipped:**

- Opaque base64url cursor of `{ timestamp, id }`
- Seek: `(timestamp, id) < (cursor_ts, cursor_id)`
- `next_cursor` from `limit + 1` fetch; null on the last page
- Tests: first/second/last page, duplicate timestamps, invalid/malformed cursors

---

## Phase 7 — GET /logs/aggregate

**Status:** done  
**Commits:**

- `63fbd2f` `feat: implement time-bucketed log aggregation`
- `e142ded` `test: add aggregation tests`

**Goal:** Time buckets `1m`, `5m`, `1h`, `1d`, then `group_by=service` and `group_by=level`.

**Shipped:**

- `GET /logs/aggregate` requires `bucket`, `since`, `until`
- Optional `group_by` and the same list filters
- PostgreSQL `date_bin` with a whitelist interval
- Empty windows return `{ buckets: [] }`

---

## Phase 8 — Retention

**Status:** done  
**Commit:** `fff4e44` `feat: add configurable log retention`

**Goal:** Configurable `RETENTION_DAYS` (default 30). Background worker, not request-path deletes. Straightforward deletes first; partitioning only if Phase 13 measurements require it.

**Shipped:**

- Env: `RETENTION_DAYS`, `RETENTION_INTERVAL_MS`, `RETENTION_BATCH_SIZE`
- Batched `DELETE` by event `timestamp`; `0` disables the worker
- Worker runs beside the HTTP server and does not overlap passes

---

## Phase 9 — Testing

**Status:** done  
**Commit:** `26291d6` `test: expand API and edge case coverage`

**Goal:** Expand unit + integration coverage: malformed JSON, mixed batches, invalid cursor, empty results, invalid dates/level, `limit > 1000`, nested attributes.

**Shipped:**

- Health, config, and HTTP edge-case suites
- Missing-field validation reports the field reason
- Nested `attr.user.id`, escaped `q=%`, aggregate `group_by` / service filter
- Suite: 56 tests

---

## Phase 10 — Performance baseline

**Status:** done  
**Commit:** recorded in [`BENCHMARKS.md`](BENCHMARKS.md)

**Goal:** Load 10K → 100K → 500K → 1M. Measure ingestion, query, aggregation, CPU, RAM **before** changing anything.

**Shipped:**

- Repeatable harness: `npx tsx scripts/bench.ts <count>`
- Baseline: ingest ~62k logs/s at 1M on this host (uncapped Docker)
- Pain points: `service+level` (p95 543ms), JSONB attr filter (p95 125ms), aggregation (p95 194ms) at 1M
- No service code was changed to improve these numbers

---

## Phase 11 — Optimize ingestion

**Status:** done  
**Commit:** `5ca3dd2` `perf: optimize batched log ingestion`

**Goal:** Compare single INSERT vs multi-row INSERT vs `COPY`. Keep the winner that was measured.

**Shipped:**

- Measured all three; one-by-one is ~146/s
- `COPY` wins at batch 500–1000 (see [`BENCHMARKS.md`](BENCHMARKS.md))
- `insertLogs` now uses `COPY ... FROM STDIN`

---

## Phase 12 — Optimize indexes

**Status:** done  
**Commit:** `cbb4aa6` `perf: optimize indexes for query workload`

**Goal:** `EXPLAIN ANALYZE` the real query shapes. Add indexes only with evidence. Every index costs ingest.

**Shipped:**

- Plans for every bench query at 1M (`scripts/explain-queries.sql`)
- Added `(service, level, timestamp DESC, id DESC)` — miss query 317 ms → 0.12 ms
- Rejected GIN, trigram, and extra aggregate indexes (see [`BENCHMARKS.md`](BENCHMARKS.md))
- COPY ingest at 1M: 57k/s → 48k/s

---

## Phase 13 — Retention optimization

**Status:** done  
**Commit:** `d4d3f7d` `perf: optimize retention for time-based data`

**Goal:** Run retention while ingesting. Watch locks, bloat, ingest degradation. Partition only if it helps.

**Shipped:**

- Concurrent COPY + batched DELETE: 59k/s → 49k/s, 0 deadlocks (see [`BENCHMARKS.md`](BENCHMARKS.md))
- Kept batch size 1000 (5000+ seq-scans the table)
- `VACUUM (ANALYZE)` after a pass that deleted rows
- Partitioning rejected: 18% ingest dip is not worth a PK/partition rewrite

---

## Phase 14 — CI

**Status:** done  
**Commit:** `cf60f2a` `ci: add build test and Docker validation pipeline`

**Goal:** GitHub Actions: install, lint, typecheck, unit tests, integration tests, build, Docker smoke test.

**Shipped:**

- `.github/workflows/ci.yml` on push/PR: `npm ci`, lint, typecheck, unit, integration (Postgres 16), build
- Separate job: `docker compose up --build --wait`, then `/health` + ingest + query

---

## Phase 15 — README

**Status:** done  
**Commit:** `ca3c3a9` `docs: add project README`

**Goal:** Document architecture, schema, indexes, JSONB, cursors, ingest, retention, measurements, trade-offs, limits.

**Shipped:**

- [`README.md`](../README.md): quick start, API examples, schema, indexes, JSONB, cursors, ingest, retention, measured trade-offs, limits

---

## Phase 16 — Optional /metrics

**Status:** skipped  
Not required. Optional operational counters deferred; Phase 17 proceeded without them.

---

## Phase 17 — Final load test

**Status:** done  
**Commit:** `9291dff` `test: record final load test results`

**Goal:** ~1M rows + ~15k logs/sec + queries + aggregation. Record p50/p95/p99, CPU, RAM, errors.

**Shipped:**

- Harness: `scripts/final-load.ts` (seed 1M, sustain paced ingest, concurrent queries)
- Seed: 1M accepted, 0 errors, **41.7k /s**
- Sustained 30s under query load: **14.5k /s** (target 15k), 0 errors; list p95 ≤ 8 ms
- Full tables in [`BENCHMARKS.md`](BENCHMARKS.md)

---

## Phase 18 — Demo

**Status:** done  
**Commit:** `2b4a77b` `docs: add five-minute demo walkthrough`

**Goal:** 5-minute walkthrough: what it is, architecture, schema, attributes, indexes, ingest, query, aggregate, retention, numbers. Be ready to run `EXPLAIN ANALYZE` live.

**Shipped:**

- [`DEMO.md`](DEMO.md): timed script with curl + live `EXPLAIN ANALYZE` (hit/miss service+level)
- `scripts/explain-queries.sql` includes the matching `checkout`+`debug` plan for demos

---
