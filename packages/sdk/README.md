# @llm-trace/sdk

Sends traces from a Node.js application to LLM Trace Platform. It has no runtime dependencies. It is not published to
npm yet; inside this repository it is available as a workspace package.

```ts
import { Tracer } from '@llm-trace/sdk';

const tracer = new Tracer({
  baseUrl: 'http://localhost:4100',
  apiKey: process.env.LLM_TRACE_API_KEY ?? '',
  environment: 'production',
});

const trace = tracer.startTrace({ name: 'support question', userId: 'user-42' });

// Runs the function, records its result or error, and passes either one through.
const documents = await trace.span({ name: 'search', type: 'retrieval' }, () => search(question));

// Or start and end a span yourself, for example to record token counts.
const call = trace.startSpan({ name: 'answer', type: 'llm', model: 'demo-small', input: messages });
try {
  const answer = await callModel(messages);
  call.end({
    output: answer.text,
    inputTokens: answer.inputTokens,
    outputTokens: answer.outputTokens,
  });
} catch (error) {
  call.fail(error);
  throw error;
} finally {
  trace.end();
}

// Before process.exit() and in signal handlers.
await tracer.shutdown();
```

Nest spans with `span.startSpan()` and `span.span()`.

## Behaviour

- **It stays out of the way.** Tracing problems never throw or reject into the application. They go to `onError`,
  which by default prints one warning per kind of problem.
- **Items are sent in the background**, in batches, at the latest one second after they are recorded. A span is sent
  when it starts and again, with a higher `version`, when it ends. If both happen before the next batch, only the
  final state is sent.
- **Memory is bounded.** Beyond 5,000 items or 16 MiB, new items are dropped and reported.
- **Failed requests are retried** on network errors, timeouts, `429` and `5xx`, with exponential backoff and jitter,
  and respect `Retry-After`. After 8 attempts a batch is dropped and reported. If the API finds a batch invalid, the
  SDK splits it, so that only the invalid item is lost.
- **Values are made valid before sending.** Cycles, binary data, unsupported characters and extreme nesting are
  replaced. A single item above 1 MiB is sent without its payloads.
- **Exit:** buffered items are sent when the event loop runs empty. The SDK installs no signal handlers; call
  `shutdown()` from yours.

## Sensitive data

Inputs, outputs and error messages are sent by default. Two options change that:

```ts
new Tracer({ baseUrl, apiKey, capturePayloads: false }); // sends none of them

new Tracer({
  baseUrl,
  apiKey,
  // Called for each value. If it throws, the value is left out.
  redact: (value, { field, spanName }) => maskEmails(value),
});
```

`metadata`, `name`, `userId` and `sessionId` are always sent as they are, so do not put sensitive content there.

## Limitations

- Payloads are copied and serialized in the calling thread when a span starts and when it ends.
- Spans are linked explicitly. There is no automatic context propagation and no instrumentation of LLM client
  libraries.
- One process owns a trace. There is no support yet for adding spans to a trace from another service.
