# Phase 10 baseline

Measured **before** any ingest, index, or retention optimization.

## How to reproduce

```bash
docker compose up -d
docker compose exec -T postgres psql -U logingest -d logingest -c "TRUNCATE logs RESTART IDENTITY;"
npx tsx scripts/bench.ts 10000
npx tsx scripts/bench.ts 100000
npx tsx scripts/bench.ts 500000
npx tsx scripts/bench.ts 1000000
```

Harness: 500-log HTTP batches, 4 concurrent `POST /logs` workers, 30 samples per query. Timestamps sit in a one-minute window on `2026-07-20`.

## Environment

- Host: Windows 10, Docker Desktop 29.7.2
- Containers were **not** capped to 1 CPU / 1 GB (the evaluation target). These numbers are optimistic relative to that box.
- App image after Phase 9. No application code was changed to make the numbers better.

## Ingestion

| Rows | Accepted | Elapsed | Throughput |
| --- | ---: | ---: | ---: |
| 10K | 10,000 | 252 ms | 39,628 /s |
| 100K | 100,000 | 2.2 s | 46,318 /s |
| 500K | 500,000 | 6.1 s | 81,406 /s |
| 1M | 1,000,000 | 16.1 s | 62,046 /s |

Rejected: 0 at every size.

Already above the 15k/s ingest goal **on this machine**. Phase 11 should still compare INSERT vs COPY under a 1 CPU / 1 GB cap before claiming victory.

## Query latency (ms)

| Query | 10K p50/p95 | 100K p50/p95 | 500K p50/p95 | 1M p50/p95 |
| --- | --- | --- | --- | --- |
| `GET /logs?limit=100` | 3.4 / 5.1 | 4.1 / 6.6 | 2.9 / 5.1 | 2.5 / 8.4 |
| `service+level` | 3.2 / 4.3 | 25 / 43 | 112 / 128 | 332 / 543 |
| `q=declined` | 3.2 / 4.2 | 3.6 / 6.5 | 3.0 / 5.1 | 4.6 / 34 |
| `attr.user_id=42` | 4.3 / 5.9 | 36 / 42 | 39 / 65 | 51 / 125 |
| `aggregate 1m` | 3.6 / 4.8 | 17 / 21 | 70 / 84 | 125 / 194 |
| `aggregate group_by=service` | 5.4 / 6.9 | 42 / 46 | 98 / 103 | 126 / 155 |

`GET /logs` without extra filters stays fast because `(timestamp, id)` matches the sort + `LIMIT`. Filtered list and aggregation get worse as the table grows — that is the Phase 12 signal.

## Resources (idle `docker stats` after each run)

| Rows | App RSS | Postgres RSS |
| --- | --- | --- |
| 10K | 45 MiB | 44 MiB |
| 100K | 68 MiB | 69 MiB |
| 500K | 71 MiB | 150 MiB |
| 1M | 73 MiB | 434 MiB |

CPU during the 100K ingest snapshot was ~10% app / ~3% Postgres. Post-run snapshots are near idle.

## Phase 11 — ingest strategy

Compared at the database, same 500-row batches unless noted. `one-by-one` was only run at 10K because it is too slow to scale.

| Strategy | 10K / batch 500 | 100K / batch 500 | 100K / batch 1000 |
| --- | ---: | ---: | ---: |
| one-by-one `INSERT` | 146 /s | — | — |
| multi-row `INSERT` | 33,475 /s | 41,295 /s | 53,386 /s |
| `COPY ... FROM STDIN` | 27,380 /s | **43,941 /s** | **58,650 /s** |

Notes:

- One-by-one is unusable (~200× slower).
- At 500 rows, `COPY` and multi-row are close; `COPY` pulls ahead at the API max of 1000.
- Multi-row cannot insert 100K rows in one statement (PostgreSQL bind limit). `COPY` can.

**Decision:** production ingest uses `COPY`. Reproduce with `npx tsx scripts/bench-insert.ts 100000 1000 --skip-one`.

## Phase 12 — indexes

`EXPLAIN ANALYZE` of the HTTP query shapes at 1M rows (same bench data: timestamps in one minute on `2026-07-20`). Plans: `scripts/explain-queries.sql`.

### Before (timestamp index only)

| Query | Plan | Exec |
| --- | --- | ---: |
| `GET /logs?limit=100` | Index Scan `logs_timestamp_id_idx`, stop at 100 | 0.3 ms |
| `service=checkout&level=error` | Index Scan + **Filter**, 1M rows removed, **0 hits** | 317 ms |
| `service=checkout&level=debug` | Index Scan + Filter, 336 removed, 100 hits | 0.2 ms |
| `q=declined` | Index Scan + Filter, 448 removed, 100 hits | 0.5 ms |
| `attr.user_id=42` (`#>>`) | Index Scan + Filter, 111k removed, 100 hits | 45 ms |
| `aggregate` 2-minute window | Seq Scan 1M + HashAggregate | 203 ms |

The Phase 10 `service+level` p95 (543 ms) is the **miss** case: bench `makeLog` ties `service` and `level` to `index % 4`, so `checkout`+`error` never exists and the timestamp index walks the whole table.

### Tried and rejected

| Candidate | Evidence |
| --- | --- |
| GIN on `attributes` (13 MB) | `#>>` does not use it (still 40 ms). `@>` would: 12 ms Bitmap Index Scan, but that changes number/bool equality vs text `#>>`. |
| `pg_trgm` on `message` | `q` already finishes in 0.5 ms by walking newest rows. |
| Extra `(timestamp, service)` for aggregate | Window contains 100% of rows; planner correctly seq-scans. |

### Kept

`logs_service_level_timestamp_id_idx` on `(service, level, timestamp DESC, id DESC)` — 47 MB at 1M rows.

| Query | After | Exec |
| --- | --- | ---: |
| `checkout`+`error` (miss) | Index Cond, 3 buffers, 0 rows | 0.12 ms |
| `checkout`+`debug` (hit) | Index Cond, stop at 100 | 0.11 ms |

### HTTP after the index (1M, `--skip-ingest`, hot cache)

| Query | Phase 10 p50/p95 | Phase 12 p50/p95 |
| --- | --- | --- |
| `GET /logs?limit=100` | 2.5 / 8.4 | 3.7 / 5.7 |
| `service+level` | 332 / **543** | 2.6 / **23** |
| `q=declined` | 4.6 / 34 | 3.6 / 5.8 |
| `attr.user_id=42` | 51 / 125 | 42 / 46 |
| `aggregate 1m` | 125 / 194 | 147 / 161 |
| `aggregate group_by=service` | 126 / 155 | 89 / 108 |

### Ingest tax (COPY, batch 1000)

| Rows | Phase 11 (no extra index) | Phase 12 (+ service/level index) |
| ---: | ---: | ---: |
| 100K | 58,650 /s | 56,982 /s |
| 1M | 57,421 /s | 47,752 /s |

Worth it: the miss query dropped ~24× on HTTP and ~2600× in `EXPLAIN ANALYZE`. COPY at 1M is still ~3× the 15k/s goal.

## Phase 13 — retention under ingest

Reproduce: `npx tsx scripts/bench-retention.ts 500000 200000 1000`. Delete plan: `scripts/explain-retention.sql`.

500k expired rows already in the table, then COPY 200k fresh rows. Cutoff `now=2026-08-11`, retention 30 days.

| Run | Ingest | Purge | Deadlocks |
| --- | ---: | ---: | ---: |
| COPY only (expired rows idle) | 58,952 /s | — | 0 |
| COPY + batched DELETE | **48,515 /s** | 500k in 5.3 s (94k /s) | **0** |

One 1000-row `DELETE` is 2.4 ms (`Index Only Scan Backward` on `logs_timestamp_id_idx`, then PK nested loop). `COPY` and `DELETE` both take `RowExclusiveLock` — they do not block each other.

### Batch size

| Batch | Delete plan | Notes |
| ---: | --- | --- |
| 1000 (default) | Index + nested loop, 2.4 ms | Keep |
| 5000 | Hash semi-join + **seq scan** of the table, 36 ms | Slower per statement as the table grows |
| 10000 | Same seq-scan plan, 40 ms | `RETENTION_BATCH_SIZE` max is 10k; do not raise the default |

### Bloat

After deleting 500k: ~480k dead tuples, heap file did not shrink (live rows sit at the end, so `VACUUM` cannot truncate). Autovacuum ran within a minute (`n_dead_tup` → 0). Heap pages stay allocated and are reused by the next `COPY`. `VACUUM FULL` would shrink the file but takes `AccessExclusiveLock` and would stall ingest.

### Partitioning

Not adopted. An 18% ingest dip (59k → 49k/s) with zero lock waits does not justify rewriting `logs` as a range-partitioned table (PK would have to include `timestamp`, and the worker would have to create/drop partitions). `DROP PARTITION` would return disk to the OS immediately; at this size FSM reuse is enough.

**Decision:** keep batched `DELETE` at 1000 rows; `VACUUM (ANALYZE)` after a pass that deleted rows.

## What the first implementation is

- Ingest is not the current bottleneck on this host.
- Unfiltered recent-log reads are cheap.
- `service` + `level`, JSONB attribute filters, and aggregation scan too much at 1M rows.
- Postgres memory grew with table size; a 1 GB cap would start to matter around the 1M mark.
