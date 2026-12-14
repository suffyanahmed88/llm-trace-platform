# Architecture

Applications send traces to an HTTP API. A trace is a tree of spans: LLM calls, tool calls, retrievals and
generic steps. The API validates and queues each batch, a worker stores it and calculates its cost, and the API
answers queries from Postgres.

```mermaid
flowchart LR
  app[Client application] -- "POST /v1/ingest" --> api
  user[API user] -- "GET /v1/traces, /v1/metrics" --> api
  ops[Operator] -- "/v1/admin/*" --> api

  subgraph api [API process]
    auth[Auth guard] --> limit[Rate limit] --> validate[Validation]
  end

  validate -- "add job" --> queue[(Redis: ingest queue)]
  queue --> worker[Worker process]
  worker -- "idempotent upserts + cost" --> db[(Postgres)]
  worker -. "attempts exhausted or permanent error" .-> dead[(Redis: dead letters)]
  dead -. "admin retry" .-> queue
  validate -- "queries" --> db
```

The API and the worker are two processes built from one codebase, so each can be scaled and restarted alone.

## Data model

```mermaid
erDiagram
  projects ||--o{ api_keys : has
  projects ||--o{ traces : owns
  traces ||--o{ spans : contains
  model_prices |o--o{ spans : "priced by"

  traces {
    uuid project_id PK
    text id PK "chosen by the client"
    int version "0 = placeholder"
    timestamptz started_at
  }
  spans {
    uuid project_id PK
    text trace_id PK
    text id PK "chosen by the client"
    int version
    text parent_span_id "not a foreign key"
    numeric cost_usd "null = unknown"
    uuid price_id FK
  }
  model_prices {
    uuid id PK
    text model
    timestamptz effective_from
  }
```

- **Client IDs are unique per project only.** `project_id` leads every primary key, so two projects can use the
  same trace ID without noticing each other.
- **`parent_span_id` is not a foreign key**, because a child can arrive before its parent. The trace endpoint shows
  a span whose parent is missing at the top level.
- **Trace totals are calculated on read**, for one page at a time. Stored counters would be faster but could drift
  from the spans after a retry or a correction.
- **Timestamps** are `timestamptz(3)` in UTC. Millisecond precision matches JavaScript, so a pagination cursor holds
  the exact stored value.

### Indexes

I checked each query with `EXPLAIN (ANALYZE)` on a generated project with 50,000 traces and 200,000 spans. That is
how the last two entries were found to be missing: without them, Postgres scanned every project's spans.

| Index                                             | Query it serves                        |
| ------------------------------------------------- | -------------------------------------- |
| `traces_started_at_idx` (project, started_at, id) | Trace list and its keyset pagination   |
| `traces_session_idx`, `traces_user_idx` (partial) | Trace list filtered by session or user |
| `spans_pkey` (project, trace, id)                 | Trace detail and per-trace totals      |
| `spans_llm_started_at_idx` (partial, LLM spans)   | Metrics over a time range              |
| `spans_error_idx`, `spans_model_idx` (partial)    | Trace list filtered by status or model |

## Ingest flow

1. The auth guard resolves the API key to a project. Nothing in the request body can name a project.
2. The batch is validated as a whole. One invalid item rejects it, and the error points at that item.
3. The API adds the batch to Redis and answers `202`. If the backlog is full or Redis is down, it answers `503` with
   `Retry-After`.
4. The worker writes the batch with two set-based upserts in one transaction, one for traces and one for spans.
5. A transient failure is retried with exponential backoff and jitter. A permanent one, such as a constraint
   violation, is not retried. Either way the batch ends up as a dead letter that an operator can list, retry or
   delete.

Delivery is at least once, so storing a batch has to be safe to repeat and independent of order.
[ADR 1](adr/0001-queued-convergent-ingest.md) explains how that works.

## Cost

A cost is `input_tokens × input price + output_tokens × output price`, calculated in Postgres with `numeric`. It uses
the price version in effect when the span started, and the span records which version that was. The API exchanges
money as decimal strings.

If the model has no price or a token count is missing, the cost is `null`, never zero. Sums cover the known costs and
report how many spans they leave out (`unpricedSpans`), so a partial total is visible as one.

## Authentication and tenant isolation

Every route requires a project API key unless it is marked `@Public()` (health checks) or `@Admin()`. A test
enumerates all documented routes and checks this. [ADR 2](adr/0002-credentials-and-tenant-isolation.md) covers the
credentials and the isolation rules.

## Limits

Every queue, pool, page and payload has an upper bound. Names in capitals are environment variables; `.env.example`
lists them all.

| Resource                           | Default                                                     | Where                                          |
| ---------------------------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| Request body                       | 1 MiB                                                       | `MAX_BODY_BYTES`                               |
| Items per batch                    | 500 traces and spans in total                               | fixed                                          |
| JSON nesting in payloads           | 64 levels                                                   | fixed                                          |
| Requests per API key               | 600 per minute, also the largest burst                      | `RATE_LIMIT_PER_MINUTE`                        |
| Batches waiting to be stored       | 1,000, then `503` (checked before each add, so approximate) | `INGEST_MAX_BACKLOG`                           |
| Batches stored in parallel         | 4 per worker                                                | `INGEST_CONCURRENCY`                           |
| Attempts per batch                 | 5, starting at a 1 s delay                                  | `INGEST_MAX_ATTEMPTS`, `INGEST_RETRY_DELAY_MS` |
| Dead letters                       | newest 1,000, for 14 days                                   | fixed                                          |
| Postgres connections               | 5 per process                                               | `DATABASE_POOL_MAX`                            |
| Postgres statement time            | 15 s                                                        | fixed                                          |
| Redis commands on the request path | 3 s                                                         | fixed                                          |
| Page size                          | 100 (50 by default)                                         | fixed                                          |
| Spans in one trace response        | 1,000, without payloads                                     | fixed                                          |
| Metrics                            | 1,000 buckets and 10,000 rows                               | fixed                                          |

Stored traces have no retention limit yet; see the limitations in the README.

Batch count and payload size together can exceed the memory of a small Redis. Redis must therefore run with
`maxmemory-policy noeviction`, as in `docker-compose.yml`: it then refuses new batches, and clients get a `503`,
instead of silently dropping accepted ones.

## Trade-offs

- **Queue instead of direct writes.** Ingest survives a slow or unavailable database, but a trace is not queryable
  the moment it is accepted. With append-only persistence at its default setting, a Redis crash can lose about the
  last second of accepted batches.
- **Postgres instead of a column store.** One well-understood database covers transactions, upserts and the current
  aggregates. Metrics scan the matching spans on each request, so very large time ranges would eventually need
  rollups or a different store.
- **SQL instead of an ORM.** The important logic is in the upserts and aggregates, which are clearer as SQL. The
  price is that row types are declared by hand and checked by integration tests rather than by the compiler.
- **Pagination follows the start time.** New traces never shift a page. A trace whose own start time is corrected
  between two page requests, for example when its placeholder is replaced, can still move.

## Migrations

Migrations are numbered SQL files in `apps/api/migrations`. `npm run db:migrate -w apps/api` applies the pending ones
in a single transaction under an advisory lock. There are no down migrations: to undo a change, add a new migration.
Deploy a schema change before the code that needs it, and keep it compatible with the version that is running.
