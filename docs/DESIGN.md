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

## Data decisions (implemented in later phases)

- **Attributes** → PostgreSQL `JSONB` (arbitrary keys without schema changes)
- **Pagination** → cursor of `timestamp` + `id`, ordered `timestamp DESC, id DESC`
- **Retention** → background worker, not request-path deletes

## Phase 1 scope

This milestone only proves:

`docker compose up` → PostgreSQL ready → application connected → `GET /health` returns 200.
