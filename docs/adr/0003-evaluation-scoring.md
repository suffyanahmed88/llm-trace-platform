# ADR 3: Score evaluations from rows in Postgres

Status: accepted

## Context

A run has up to 1,000 results with up to 10 scorers each. Workers can crash, and queue jobs can be lost or delivered
twice. Most scorers are cheap functions, for which a repetition does not matter. A judge model is different: every
call costs money, takes seconds and can fail in many ways.

## Decision

**The pending scores are the list of work.** Storing a result also stores one `pending` row for each scorer, in the
same transaction. A queue job only says "this run may have work". Losing one is harmless, because each worker
regularly looks for pending rows that nobody works on. A duplicate finds nothing to do.

**A worker claims rows for a limited time.** It moves their `due_at` into the future in one statement that skips rows
locked by others. Until then no other worker takes them. If the worker dies, the time runs out and another one
continues. The claim of a judge call is longer than all its attempts can take, so a slow call is not repeated.

**The first saved score stays.** A score is only written to a row that is still pending. After three claims without a
result, the score becomes an error, so an item that crashes the worker cannot do so forever.

**The budget is reserved before each call.** One atomic statement adds the highest possible cost to the run, unless
that would exceed the budget. The upper bound counts every byte of the prompt as a token and assumes the longest
answer. After the call, the real cost replaces the reservation. If no answer arrived, nobody knows whether the
provider will charge for the call, so the reservation stays.

**An error is not a score.** If a scorer cannot decide, the row gets the state `error` and no value. A database
constraint makes it impossible to store a value with it.

## The remaining window

If a worker dies after the provider answered and before the score is saved, the answer is lost. After the claim runs
out, the call is made and paid again. Saving first is impossible, and the Chat Completions API documents no
idempotency key that would return the first answer. The window lasts for the two writes after a call. The number of
claims limits how often it can happen to one score, and since the first reservation is never released, the budget
holds even then. `judgeCostUsd` does not include such a lost call; `reservedUsd` shows its upper bound.

The budget also relies on the price table. If a price there is too low, the run can spend more than its budget.

## Alternatives

- _One queue job for each score_ would let the queue handle retries, but up to 10,000 jobs would compete for the Redis
  memory that ingest needs, and Redis and Postgres could disagree about what is left to do.
- _Scoring in the API request_ needs no worker, but a judge takes far longer than a request should.
- _Never repeating a claimed judge call_ closes the window above, but every crash or deployment would leave items
  without a score that someone has to repeat by hand.

## Consequences

- Scoring resumes after a crash without an operator. A judge score that was interrupted waits for its claim to end,
  about six minutes with the default settings.
- The judge, its model and all scorer versions are fixed when a run is created. If the configured judge changes before
  a run is scored, its remaining scores become errors, because scores of two judges cannot be compared.
- A small budget can skip items although the real cost would have fitted, because the reservations are high.
