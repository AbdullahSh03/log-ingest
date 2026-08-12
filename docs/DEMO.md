# Demo walkthrough (~5 minutes)

Speak from this script. Commands are copy-paste ready. Full design: [`DESIGN.md`](DESIGN.md). Numbers: [`BENCHMARKS.md`](BENCHMARKS.md).

## Before you start (2 minutes, once)

```bash
docker compose up --build -d --wait
curl -s http://127.0.0.1:8080/health
# {"status":"ok"}
```

Optional: seed enough rows so `EXPLAIN` is interesting (skip if you already ran the final load).

```bash
npx tsx scripts/bench.ts 100000
```

Have a second terminal ready for Postgres:

```bash
docker compose exec -T postgres psql -U logingest -d logingest
```

---

## 0:00 — What it is (30 s)

> Mini Datadog/Loki-style **log service** on PostgreSQL only.
> Ingest structured logs, filter them, page with a cursor, aggregate by time bucket, expire old rows in the background.
> **Correct first, then fast** — no Redis, Kafka, or Kubernetes. Every optimization was measured.

Point at the stack: TypeScript, Fastify, `pg`, Zod, Vitest, Docker Compose, GitHub Actions.

---

## 0:30 — Architecture (30 s)

```text
HTTP controller  →  service  →  repository  →  PostgreSQL
```

> Controllers parse with Zod. Services own use cases. Repositories own SQL.
> Controllers **never** concatenate user input into SQL strings.
> One Node process: HTTP + `pg` pool + retention timer. Migrations run on startup under an advisory lock.

---

## 1:00 — Schema + attributes (45 s)

Show the table (or recite):

| Column | Role |
| --- | --- |
| `id` | `BIGINT` identity — cheap ingest, cursor tie-break |
| `timestamp` | event time (`TIMESTAMPTZ`) |
| `level` | enum `debug\|info\|warn\|error` |
| `service` / `message` | non-empty text |
| `attributes` | **JSONB object** — arbitrary keys, nested objects OK, **no arrays** |
| `created_at` | insert time |

> Attributes stay schemaless without migrations. Query with `attr.user_id` or nested `attr.user.id`.
> Lookup is text equality (`#>>`), so string `"42"` and number `42` both match the query param. That is why we did **not** switch to `@>` for a GIN index.

---

## 1:45 — Live ingest + query + aggregate (90 s)

**Ingest** (mixed batch keeps valid rows):

```bash
curl -s http://127.0.0.1:8080/logs \
  -H 'content-type: application/json' \
  -d '{
    "logs": [
      {
        "timestamp": "2026-07-20T14:32:01.123Z",
        "level": "error",
        "service": "checkout",
        "message": "payment declined",
        "attributes": { "user_id": "42", "user": { "id": "42" }, "retries": 3 }
      },
      {
        "timestamp": "not-a-date",
        "level": "info",
        "service": "auth",
        "message": "ignored"
      }
    ]
  }'
```

Expect: `{ "accepted": 1, "rejected": [{ "index": 1, "reason": "invalid timestamp" }] }`.

Say: > Valid rows use PostgreSQL **`COPY`**. One-by-one INSERT was ~146/s; COPY won at batch 500–1000.

**Query + cursor:**

```bash
curl -s 'http://127.0.0.1:8080/logs?service=checkout&level=error&limit=2'
curl -s 'http://127.0.0.1:8080/logs?q=declined&attr.user_id=42&limit=5'
```

> Newest first: `timestamp DESC, id DESC`. Cursor is opaque `timestamp` + `id`. Seek `(timestamp, id) < (cursor_ts, cursor_id)` so equal timestamps never skip or duplicate.

**Aggregate:**

```bash
curl -s 'http://127.0.0.1:8080/logs/aggregate?bucket=1m&since=2026-07-20T14:00:00.000Z&until=2026-07-20T15:00:00.000Z&group_by=service'
```

> Buckets via `date_bin` with a whitelist (`1m` / `5m` / `1h` / `1d`). Same filters as list.

---

## 3:15 — Indexes + live EXPLAIN (75 s)

> Two indexes only, both from `EXPLAIN ANALYZE`:
>
> 1. `(timestamp DESC, id DESC)` — default list and cursors  
> 2. `(service, level, timestamp DESC, id DESC)` — filtered list  
>
> Rejected GIN, trigram, and extra aggregate indexes after measuring.

In `psql` (paste one at a time):

```sql
-- Default list: Index Scan, stop at 100
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
ORDER BY timestamp DESC, id DESC
LIMIT 100;

-- service+level hit: Index Cond on logs_service_level_timestamp_id_idx
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
WHERE service = 'checkout' AND level = 'debug'
ORDER BY timestamp DESC, id DESC
LIMIT 100;

-- Before the composite index, a miss pair walked 1M rows (~317 ms).
-- After: Index Cond, ~0.1 ms even when zero rows match.
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, timestamp, level, service, message, attributes, created_at
FROM logs
WHERE service = 'checkout' AND level = 'error'
ORDER BY timestamp DESC, id DESC
LIMIT 100;
```

Or run the full suite:

```bash
# PowerShell
Get-Content scripts\explain-queries.sql | docker compose exec -T postgres psql -U logingest -d logingest
```

Talking point if asked about `attr.*` / aggregate: > Attribute `#>>` still walks; wide aggregates seq-scan when the window is the whole table. We accepted that at 1M rather than change equality semantics or over-index.

---

## 4:30 — Retention + numbers (30 s)

> Retention is a **background worker**, not on the request path.
> Batched `DELETE` by event `timestamp`, then `VACUUM (ANALYZE)` if anything was deleted.
> Concurrent COPY + DELETE: ingest 59k → 49k/s, **zero deadlocks**. Partitioning rejected — an 18% dip is not worth rewriting the PK.

Headline numbers (uncapped host — say that out loud):

| Claim | Number |
| --- | --- |
| Burst ingest 1M | ~42k logs/s |
| Sustained ~15k/s + queries | ~14.5k/s, **0 errors** |
| List / service+level under load | p95 ≤ **8 ms** |
| `service+level` before → after index | 543 ms p95 → **23 ms** |

Reproduce: `npx tsx scripts/final-load.ts`

---

## Close (one sentence)

> PostgreSQL as the source of truth, parameterized SQL everywhere, optimize only with measurements — and the numbers hold at a million rows.

## If they ask…

| Question | Answer |
| --- | --- |
| Why not GIN? | `#>>` cannot use it; `@>` would change number/bool vs text equality. |
| Why not partitions? | Measured; 18% ingest tax, zero lock pain — not worth PK change. |
| Why COPY? | Beat multi-row INSERT at API max 1000; one-by-one unusable. |
| 1 CPU / 1 GB? | Our benches are uncapped; Postgres ~554 MiB at 1.4M rows — that box would be tight. |
| Where is the code? | `src/http` → `src/logs` → `src/db`. Migrations in `migrations/`. |
