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

## What the first implementation is

- Ingest is not the current bottleneck on this host.
- Unfiltered recent-log reads are cheap.
- `service` + `level`, JSONB attribute filters, and aggregation scan too much at 1M rows.
- Postgres memory grew with table size; a 1 GB cap would start to matter around the 1M mark.
