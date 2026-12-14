# ADR 1: Queue ingest and make storage convergent

Status: accepted

## Context

Clients send batches from several processes, retry after timeouts, and may report a span twice: once when it starts
and again when it ends. Batches are stored by parallel workers. The same item can therefore arrive twice, late, or
before the trace it belongs to, and a worker can die halfway through a batch.

## Decision

**Queue.** The API validates a batch, adds it to a BullMQ queue in Redis and answers `202`. A worker stores it.

**Versions.** Every trace and span carries an integer `version` (default 1), and each event holds the complete state
of the item. The highest version wins; equal or lower versions are ignored. The stored result depends only on which
events arrived, not on their order or how often they arrived. Two different events with the same ID and version are a
client error; the first one stored wins.

**Placeholders.** A span that arrives before its trace creates the trace with version 0 and the earliest known span
start. Any real trace event has a higher version and replaces it.

**Lock order.** A batch writes its traces and then its spans, both sorted by key. Workers handling overlapping
batches take locks in the same order and do not deadlock.

**Dead letters.** A batch that cannot be stored stays in BullMQ's failed set. The move there is atomic with the last
attempt.

## Alternatives

- _First write wins_ is simpler, but a span could never be updated when it ends.
- _Last write wins by arrival_ lets a delayed start event overwrite the finished span.
- _Merging individual fields_ needs a rule for every field and makes it impossible to clear one.
- _Rejecting spans without a trace_ pushes ordering onto every client.
- _A separate dead-letter queue or table_ needs a second write that can fail after the first. A Postgres table would
  also be unavailable exactly when Postgres is the reason for the failure.

## Consequences

- Clients can retry any failed or timed-out request without checking what happened to it.
- Clients must increase `version` when they resend an item with changes. The planned SDK will do this.
- Dead letters use Redis memory, so they are limited in number and age. An operator has to act on them in time.
