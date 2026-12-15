# LLM Trace Platform

Tracing for LLM applications. A TypeScript SDK records traces: trees of LLM, tool, retrieval and generic spans. The
service stores them asynchronously and calculates token costs. A dashboard shows individual traces, and cost, latency
and errors over time.

**Status:** the SDK, the API with its worker, and the dashboard work today. Datasets, evaluations and the comparison of
runs work through the API only; the [roadmap](#roadmap) lists what is not built yet.

![Metrics page with cost, tokens, latency and error rate of a demo project](docs/images/metrics.png)

![Trace page with the span timeline and the input and output of the selected span](docs/images/trace.png)

_Screenshots of the running dashboard. All data in them is invented and comes from `npm run demo`._

## What it does

- **Record** traces with the [SDK](packages/sdk/README.md). It sends batches in the background, retries, limits its
  memory, can redact payloads, and never throws into the application.
- **Ingest** batches through a Redis queue, with retries and dead letters. Sending a batch twice, or spans before their
  trace, gives the same result as perfect delivery.
- **Calculate costs** from a versioned price table. An unknown model has an unknown cost (`null`), not a zero cost.
- **Explore** traces in the dashboard or through the API: filters, keyset pagination, and a trace as a span tree.
- **Aggregate** cost, tokens, p50/p95 latency and error rate by model and time bucket.
- **Evaluate** a prompt or model against a versioned dataset, with deterministic scorers and an optional LLM judge with
  a budget. Missing items and scorer errors are shown, never hidden in an average.
- **Compare** two runs on the same dataset version item by item, with an interval for paired data and a verdict only
  when the changed items support one.
- **Isolate projects.** Each project has its own hashed, revocable API keys, and every query is scoped by the key.

[docs/architecture.md](docs/architecture.md) describes the design, the data model and all resource limits. Three
decision records go deeper: [how ingest stays correct](docs/adr/0001-queued-convergent-ingest.md),
[credentials and isolation](docs/adr/0002-credentials-and-tenant-isolation.md), and
[how evaluations are scored without paying twice](docs/adr/0003-evaluation-scoring.md).

**Stack:** TypeScript, NestJS, Next.js, PostgreSQL 17, Redis 8 with BullMQ, Zod, Vitest, Playwright, Docker, GitHub
Actions.

## Run it locally

You need Node.js 24 and Docker. The commands are for a POSIX shell such as Git Bash, and use ports 4100, 4101, 55432
and 56379.

```sh
npm ci
npm run setup      # creates .env with two generated secrets
npm run stack:up   # builds and starts everything in Docker, and waits until it is healthy
npm run demo       # sends invented traces and prints an API key
```

Open <http://localhost:4101> and sign in with the printed key. The API documentation, generated from the validation
schemas, is at <http://localhost:4100/docs>. `npm run stack:down` stops the containers and keeps the data.

### Without Docker for the application

Only Postgres and Redis run in Docker, the rest in Node.js. Use this to work on the code.

```sh
npm ci
npm run setup
npm run infra:up
npm run build
npm run db:migrate -w apps/api
```

Start the three processes in separate terminals. The worker uses port 4110 for its health checks.

```sh
npm start -w apps/api             # http://localhost:4100
npm run start:worker -w apps/api
npm start -w apps/dashboard       # http://localhost:4101; "npm run dev -w apps/dashboard" reloads on changes
```

### Use the API directly

`npm run demo` creates a project for you. To do it yourself, create a project and an API key, using the values
printed by each command:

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

| Endpoint                                | Credential | Purpose                                                                     |
| --------------------------------------- | ---------- | --------------------------------------------------------------------------- |
| `POST /v1/ingest`                       | API key    | Queue a batch of traces and spans                                           |
| `GET /v1/project`                       | API key    | The project that the key belongs to                                         |
| `GET /v1/traces`                        | API key    | List traces; filter by time, status, model, environment, user or session    |
| `GET /v1/traces/:traceId`               | API key    | One trace with its span tree                                                |
| `GET /v1/traces/:traceId/spans/:spanId` | API key    | One span with input, output and metadata                                    |
| `GET /v1/metrics/llm`                   | API key    | Cost, tokens, latency and error rate by model and time bucket               |
| `GET /v1/datasets`, `.../:datasetId`    | API key    | List datasets, get one                                                      |
| `/v1/datasets/:datasetId/versions`      | API key    | Publish and list versions; `.../:version` and `.../:version/items` read one |
| `POST .../:datasetId/items/from-span`   | API key    | Publish a version with one more item, taken from a span                     |
| `PUT /v1/evaluation-runs/:runId`        | API key    | Create an evaluation run; `GET` returns its progress and summary            |
| `GET /v1/evaluation-runs`               | API key    | List runs; filter by dataset                                                |
| `.../evaluation-runs/:runId/results`    | API key    | Submit outputs; list items with their scores, optionally only problems      |
| `.../evaluation-runs/:runId/comparison` | API key    | Compare with a baseline; `.../items` lists the items that changed           |
| `.../:runId/finish`, `.../cancel`       | API key    | Stop taking results; stop scoring                                           |
| `/v1/admin/projects`, `.../api-keys`    | operator   | Create and list projects; create, list and revoke keys                      |
| `/v1/admin/model-prices`                | operator   | Add and list price versions                                                 |
| `/v1/admin/dead-letters`                | operator   | List, retry and delete batches that could not be stored                     |
| `GET /health/live`, `/health/ready`     | none       | Liveness, and readiness of Postgres and Redis                               |

The worker serves the same two health checks on port 4110.

Every error has the same shape: `{ "error": { "code", "message", "requestId", "details"? } }`. The request ID is also
in the `x-request-id` header, in the API logs, and in the worker logs of a batch that failed.

## Develop

```sh
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration   # needs npm run infra:up
npm run build
npm run test:e2e           # needs npm run stack:up and a browser: npx playwright install chromium
```

Integration tests run the real API and worker against real Postgres and Redis, in a separate `llmtrace_test` database.
End-to-end tests drive the dashboard in a browser against the whole stack, in a light desktop and a dark mobile
layout, and check each page with axe. CI runs all of these commands.

```
packages/sdk/         client library
packages/contracts/   Zod schemas of the query API, shared by the API and the dashboard
apps/api/             API and worker: SQL migrations, source, integration tests
apps/dashboard/       Next.js dashboard and end-to-end tests
examples/demo-data/   script that sends invented traces through the SDK
docs/                 architecture and decision records
```

## Known limitations

- Stored traces are kept forever. There is no retention policy and no endpoint to delete a project or a trace.
- Costs cover input and output tokens only. Cached, batch or reasoning token prices are not modelled, and a price
  applies to an exact model name.
- Adding a price does not update the cost of spans that are already stored.
- The server stores payloads as they arrive. Personal data has to be redacted in the application, for which the SDK
  has a hook.
- The SDK does not pass context between functions automatically, does not instrument LLM client libraries, and is not
  published to npm.
- There are no user accounts or roles, and no audit log. The dashboard is opened with a project API key, so everyone
  who has the key sees the whole project. Projects, keys and prices are managed only through the admin API, with a
  shared operator token.
- The judge adapter was tested against a local server that imitates the Chat Completions API, never against a live one.
  The default judge is a fake that compares words.
- A judge can be wrong, and text in the output it grades can influence it despite the separation.
- The rate limiter allows requests when Redis is unavailable. Failed logins, in the API and in the dashboard, are not
  limited by IP address; a public deployment should do that at its proxy, which also has to provide HTTPS.
- The dashboard shows times in UTC and does not refresh by itself.
- Nothing alerts on dead letters or failed health checks, and there is no metrics endpoint for the service itself.
- A status or model filter that matches few traces has to walk through the project's other traces in the range.
- `docker-compose.yml` is for local use: development mode, published database passwords and no TLS.
- No load test has been run, so this README makes no statement about throughput.

## Roadmap

Not built yet, in the planned order:

1. **Evaluations:** a command that fails a CI job on a regression, with an example that needs no key, and dashboard
   pages for datasets, runs and comparisons.
2. **Repository upkeep:** automated dependency updates (Dependabot), a secret scan in CI, and actions pinned to commit
   hashes.
3. **Operations:** a metrics endpoint, retention, a runbook, a load test and a threat model.
4. **Further metrics**, such as breakdowns by environment, user and span type.

## License

[MIT](LICENSE)
