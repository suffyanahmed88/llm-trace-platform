# ADR 2: Credentials and tenant isolation

Status: accepted

## Context

Traces contain prompts, completions and user identifiers, so one project must never see another's data. The service
also needs a way to create the first project, and no management endpoint may be open while that happens.

## Decision

**Two kinds of credentials.** Project API keys give access to one project's data. A single operator token, set through
`ADMIN_TOKEN`, gives access to `/v1/admin`: projects, keys, prices and dead letters. Neither works in place of the
other. The API does not start without an `ADMIN_TOKEN` of at least 32 characters, so there is no open setup phase and
no default credential.

**Key storage.** A key contains 256 random bits and is shown once. Only its SHA-256 digest is stored. A slow password
hash protects guessable secrets; it would add nothing here except latency on every request.

**No key cache.** Each request looks the key up by its indexed digest, so a revoked key stops working on the next
request.

**Isolation.** The project always comes from the key. Four things enforce that:

1. Request schemas reject unknown fields, so a `projectId` in a body or query is an error rather than ignored.
2. Queries on tenant data take a branded `ProjectId` type. Passing a plain string does not compile.
3. `project_id` is part of the primary keys and of the foreign key from spans to traces, so the database itself
   refuses to attach a span to another project's trace.
4. Another project's trace and a trace that does not exist produce the same `404`.

## Alternatives

- _Row-level security_ would add a check inside the database. It needs a per-transaction setting and a second
  database role, and with few queries it was not worth that yet. It is the next step if the number of queries grows.
- _User accounts with roles_ would identify people. Until the platform needs that, the dashboard signs in with a
  project API key, and administration has no user interface.

## Consequences

- The operator token is shared, so the logs cannot tell operators apart. Rotating it means a restart.
- The operator can list and delete dead letters, but the list describes batches without showing their content.
- Failed authentication attempts are not rate limited by IP address. Guessing a 256-bit key is not feasible, but
  a public deployment should limit such traffic at its proxy.
