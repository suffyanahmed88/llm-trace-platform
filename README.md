# LLM Trace Platform

A backend for tracing LLM applications. Applications send traces (trees of LLM, tool, retrieval and generic spans)
to an HTTP API. The service stores them asynchronously, calculates token costs, and answers queries about individual
traces and about cost, latency and errors over time.

**Status:** the API and its worker exist today. The client SDK, evaluations and the dashboard are on the
[roadmap](#roadmap) and are not built yet.

## What it does

- **Ingest** batches of traces and spans through a Redis queue, with retries and dead letters. Sending a batch twice,
  or spans before their trace, gives the same result as perfect delivery.
- **Calculate costs** from a versioned price table. An unknown model has an unknown cost (`null`), not a zero cost.
- **Query** traces with filters and keyset pagination, a trace as a span tree, and single spans with their payloads.
- **Aggregate** cost, tokens, p50/p95 latency and error rate by model and time bucket.
- **Isolate projects.** Each project has its own hashed, revocable API keys, and every query is scoped by the key.

[docs/architecture.md](docs/architecture.md) describes the design, the data model and all resource limits. Two
decision records go deeper: [how ingest stays correct](docs/adr/0001-queued-convergent-ingest.md) and
[credentials and isolation](docs/adr/0002-credentials-and-tenant-isolation.md).

**Stack:** TypeScript, NestJS, PostgreSQL 17, Redis 8 with BullMQ, Zod, Vitest, GitHub Actions.

## Run it locally

You need Node.js 24 and Docker. The commands are for a POSIX shell such as Git Bash, and use ports 4100, 55432 and 56379.

```sh
npm ci
npm run infra:up          # Postgres and Redis in Docker
cp .env.example .env
```

Generate an operator token and paste it into `.env` as `ADMIN_TOKEN`. The API does not start without it.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Build, create the tables, and add sample prices. The prices are invented values for fictional models; edit
`apps/api/sample-prices.json` or use the admin API to enter the prices you actually pay.

```sh
npm run build
npm run db:migrate -w apps/api
npm run db:seed-sample-prices -w apps/api
```

Start the two processes in separate terminals:

```sh
npm start -w apps/api             # API on http://localhost:4100
npm run start:worker -w apps/api
```

API documentation generated from the validation schemas is at <http://localhost:4100/docs>. Stop the containers with
`npm run infra:down`.

### Send a trace

Create a project and an API key, using the values printed by each command:

```sh
export ADMIN_TOKEN=...   # the value from .env

curl -s localhost:4100/v1/admin/projects -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"demo"}'

export PROJECT_ID=...    # "id" from the response

curl -s localhost:4100/v1/admin/projects/$PROJECT_ID/api-keys -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' -d '{"name":"local"}'

export API_KEY=...       # "key" from the response; it is shown only once
```

Send a trace and read it back:

```sh
curl -s localhost:4100/v1/ingest -H "authorization: Bearer $API_KEY" -H 'content-type: application/json' -d '{
  "traces": [{ "id": "trace-1", "name": "support question", "startedAt": "2026-06-01T12:00:00Z" }],
  "spans": [{
    "traceId": "trace-1", "id": "span-1", "type": "llm", "name": "answer", "model": "demo-small",
    "inputTokens": 1200, "outputTokens": 300,
    "startedAt": "2026-06-01T12:00:00Z", "endedAt": "2026-06-01T12:00:01.500Z"
  }]
}'

curl -s localhost:4100/v1/traces/trace-1 -H "authorization: Bearer $API_KEY"
curl -s 'localhost:4100/v1/metrics/llm?from=2026-06-01T00:00:00Z&to=2026-06-02T00:00:00Z' \
  -H "authorization: Bearer $API_KEY"
```

## API

| Endpoint                                | Credential | Purpose                                                                  |
| --------------------------------------- | ---------- | ------------------------------------------------------------------------ |
| `POST /v1/ingest`                       | API key    | Queue a batch of traces and spans                                        |
| `GET /v1/traces`                        | API key    | List traces; filter by time, status, model, environment, user or session |
| `GET /v1/traces/:traceId`               | API key    | One trace with its span tree                                             |
| `GET /v1/traces/:traceId/spans/:spanId` | API key    | One span with input, output and metadata                                 |
| `GET /v1/metrics/llm`                   | API key    | Cost, tokens, latency and error rate by model and time bucket            |
| `/v1/admin/projects`, `.../api-keys`    | operator   | Create and list projects; create, list and revoke keys                   |
| `/v1/admin/model-prices`                | operator   | Add and list price versions                                              |
| `/v1/admin/dead-letters`                | operator   | List, retry and delete batches that could not be stored                  |
| `GET /health/live`, `/health/ready`     | none       | Liveness, and readiness of Postgres and Redis                            |

Every error has the same shape: `{ "error": { "code", "message", "requestId", "details"? } }`. The request ID is also
in the `x-request-id` header, in the API logs, and in the worker logs of a batch that failed.

## Develop

```sh
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration   # needs npm run infra:up
npm run build
```

Integration tests run the real API and worker against real Postgres and Redis. They create and use a separate
`llmtrace_test` database. CI runs the same commands, starting from an empty database.

```
apps/api/
  migrations/     numbered SQL migrations
  src/            auth, ingest, traces, metrics, prices, projects, plus main.ts and worker.ts
  test/           integration tests
docs/             architecture and decision records
```

## Known limitations

- Stored traces are kept forever. There is no retention policy and no endpoint to delete a project or a trace.
- Costs cover input and output tokens only. Cached, batch or reasoning token prices are not modelled, and a price
  applies to an exact model name.
- Adding a price does not update the cost of spans that are already stored.
- Payloads are stored as they are sent. There is no redaction of personal data.
- The operator token is shared: there are no user accounts, roles or audit log.
- The rate limiter allows requests when Redis is unavailable. Failed logins are not limited by IP address.
- The worker has no health endpoint, and nothing alerts on dead letters.
- A status or model filter that matches few traces has to walk through the project's other traces in the range.
- No load test has been run, so this README makes no statement about throughput.

## Roadmap

Not built yet, in the planned order:

1. **TypeScript SDK** that batches, retries and assigns versions.
2. **Evaluations:** datasets, deterministic scorers, an LLM judge behind a provider interface, and comparison of runs
   to catch regressions.
3. **Dashboard** in Next.js for traces, metrics and evaluation runs.
4. **Operations:** Docker images, a metrics endpoint, retention, a runbook and a load test.
5. **Further metrics**, such as breakdowns by environment, user and span type.

## License

[MIT](LICENSE)
