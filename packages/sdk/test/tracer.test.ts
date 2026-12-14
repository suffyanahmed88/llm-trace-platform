import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type TraceError, Tracer, type TracerOptions } from '../src/index.js';
import { FakeApi } from './fake-api.js';

let api: FakeApi;
let errors: TraceError[];

beforeEach(async () => {
  api = await FakeApi.start();
  errors = [];
});
afterEach(() => api.stop());

const createTracer = (options: Partial<TracerOptions> = {}) =>
  new Tracer({
    baseUrl: api.url,
    apiKey: 'test-key',
    retryBaseMs: 1,
    flushIntervalMs: 60_000,
    flushOnExit: false,
    onError: (error) => errors.push(error),
    ...options,
  });

describe('recording', () => {
  it('sends one record per finished item, with the trace and parent IDs filled in', async () => {
    const tracer = createTracer({ environment: 'test' });
    const trace = tracer.startTrace({ name: 'request', userId: 'u1' });
    const root = trace.startSpan({ name: 'agent' });
    const child = root.startSpan({ name: 'answer', type: 'llm', model: 'm', input: 'hi' });
    child.end({ output: 'hello', inputTokens: 1, outputTokens: 2 });
    root.end();
    trace.end();
    await tracer.flush();

    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.authorization).toBe('Bearer test-key');
    expect(api.traces).toMatchObject([
      { id: trace.id, version: 2, name: 'request', environment: 'test', userId: 'u1' },
    ]);
    expect(api.spans).toMatchObject([
      { id: root.id, traceId: trace.id, version: 2, type: 'generic' },
      {
        id: child.id,
        parentSpanId: root.id,
        version: 2,
        model: 'm',
        input: 'hi',
        output: 'hello',
        inputTokens: 1,
        outputTokens: 2,
      },
    ]);
    expect(errors).toEqual([]);
  });

  it('sends an unfinished item first and a higher version when it ends', async () => {
    const tracer = createTracer();
    const span = tracer.startTrace().startSpan({ name: 'slow', input: 'kept' });
    await tracer.flush();
    span.end({ output: 'done' });
    span.end({ output: 'ignored second end' });
    await tracer.flush();

    expect(api.spans).toMatchObject([
      { version: 1, input: 'kept' },
      { version: 2, input: 'kept', output: 'done' },
    ]);
    expect(api.spans[0]).not.toHaveProperty('endedAt');
  });

  it('passes results and errors of a wrapped function through', async () => {
    const tracer = createTracer();
    const trace = tracer.startTrace();
    await expect(trace.span({ name: 'ok' }, () => Promise.resolve(42))).resolves.toBe(42);
    const failure = new Error('tool failed');
    await expect(trace.span({ name: 'bad' }, () => Promise.reject(failure))).rejects.toBe(failure);
    await tracer.flush();
    expect(api.spans).toMatchObject([
      { name: 'ok', output: 42 },
      { name: 'bad', status: 'error', statusMessage: 'tool failed' },
    ]);
  });
});

describe('payloads', () => {
  const recordSecret = async (options: Partial<TracerOptions>) => {
    const tracer = createTracer(options);
    const span = tracer.startTrace().startSpan({ name: 's', input: { prompt: 'secret' } });
    span.fail(new TypeError('secret in the message'), { output: 'secret' });
    await tracer.flush();
    return { span: api.spans[0], sent: JSON.stringify(api.requests) };
  };

  it('can be left out entirely', async () => {
    const { span, sent } = await recordSecret({ capturePayloads: false });
    expect(sent).not.toContain('secret');
    expect(span).toMatchObject({ status: 'error', statusMessage: 'TypeError' });
  });

  it('can be redacted', async () => {
    const { span } = await recordSecret({
      redact: (value, { field, spanName }) =>
        `${spanName}.${field}: ${JSON.stringify(value).replaceAll('secret', '***')}`,
    });
    expect(span).toMatchObject({
      input: 's.input: {"prompt":"***"}',
      output: 's.output: "***"',
      statusMessage: 's.error: "*** in the message"',
    });
  });

  it('are left out, not sent in the clear, when redaction fails', async () => {
    const { sent } = await recordSecret({
      redact: () => {
        throw new Error('bug');
      },
    });
    expect(sent).not.toContain('secret');
    expect(errors.map((error) => error.code)).toContain('payload_omitted');
  });

  it('are dropped from an item that is too large to send', async () => {
    const tracer = createTracer();
    tracer.startTrace().startSpan({ name: 'big', input: 'x'.repeat(2 * 1024 * 1024) });
    await tracer.flush();
    expect(api.spans).toMatchObject([{ name: 'big', metadata: { payloadOmitted: 'too large' } }]);
    expect(errors).toMatchObject([{ code: 'payload_omitted', lostItems: 0 }]);
  });
});

describe('delivery', () => {
  const recordSpans = (tracer: Tracer, count: number) => {
    const trace = tracer.startTrace();
    for (let i = 0; i < count; i++) trace.startSpan({ name: `s${i}` }).end();
  };

  it('splits batches by item count and by size', async () => {
    const tracer = createTracer();
    recordSpans(tracer, 600);
    await tracer.flush();
    for (const { body } of api.requests) {
      expect(body.traces.length + body.spans.length).toBeLessThanOrEqual(500);
    }
    expect(new Set(api.spans.map((span) => span.id)).size).toBe(600);

    api.requests.length = 0;
    const trace = tracer.startTrace();
    for (let i = 0; i < 5; i++) trace.startSpan({ name: 'big', input: 'é'.repeat(200_000) });
    await tracer.flush();
    expect(api.requests.length).toBeGreaterThan(1);
    expect(api.spans).toHaveLength(5);
    for (const { bytes } of api.requests) expect(bytes).toBeLessThanOrEqual(1024 * 1024);
  });

  it('retries transient failures with the same data and honours Retry-After', async () => {
    api.reply = (_body, attempt) =>
      [{ status: 503 }, { status: 429, headers: { 'retry-after': '1' } }][attempt - 1] ?? {
        status: 202,
      };
    const tracer = createTracer();
    recordSpans(tracer, 1);
    const started = performance.now();
    await tracer.flush();
    expect(performance.now() - started).toBeGreaterThan(950);
    expect(api.requests).toHaveLength(3);
    expect(api.requests[2]?.body).toEqual(api.requests[0]?.body);
    expect(errors).toEqual([]);
  });

  it('retries a request that times out', async () => {
    api.reply = (_body, attempt) => ({ status: 202, delayMs: attempt === 1 ? 5_000 : 0 });
    const tracer = createTracer({ requestTimeoutMs: 50 });
    recordSpans(tracer, 1);
    await tracer.flush();
    expect(api.requests).toHaveLength(2);
  });

  it('gives up after the last attempt and reports the loss', async () => {
    api.reply = () => ({ status: 500 });
    const tracer = createTracer({ maxAttempts: 3 });
    recordSpans(tracer, 1);
    await tracer.flush();
    expect(api.requests).toHaveLength(3);
    expect(errors).toMatchObject([{ code: 'delivery_failed', lostItems: 2 }]);
  });

  it('does not retry a rejected key', async () => {
    api.reply = () => ({ status: 401 });
    const tracer = createTracer();
    recordSpans(tracer, 1);
    await tracer.flush();
    expect(api.requests).toHaveLength(1);
    expect(errors).toMatchObject([{ code: 'delivery_failed' }]);
    expect(String(errors[0])).not.toContain('test-key');
  });

  it('loses only the item that the API finds invalid', async () => {
    api.reply = (body) => ({ status: body.spans.some((s) => s['name'] === 's7') ? 400 : 202 });
    const tracer = createTracer();
    recordSpans(tracer, 20);
    await tracer.flush();
    const accepted = api.requests
      .filter((r) => !r.body.spans.some((s) => s['name'] === 's7'))
      .flatMap((r) => r.body.spans);
    expect(accepted).toHaveLength(19);
    expect(errors).toMatchObject([{ code: 'delivery_failed', lostItems: 1 }]);
  });

  it('bounds the buffer while the API is down, and keeps what it already has', async () => {
    api.reply = () => ({ status: 503 });
    const tracer = createTracer({ maxBufferedItems: 10, maxAttempts: 1 });
    recordSpans(tracer, 100);
    await tracer.flush();
    expect(api.spans.map((span) => span['name'])).toEqual(
      Array.from({ length: 9 }, (_, i) => `s${i}`),
    );
    expect(errors.filter((error) => error.code === 'dropped').length).toBeGreaterThanOrEqual(91);

    const small = createTracer({ maxBufferedBytes: 1_000 });
    small.startTrace().startSpan({ name: 'big', input: 'x'.repeat(2_000) });
    expect(errors.at(-1)).toMatchObject({ code: 'dropped', lostItems: 1 });
  });
});

describe('lifecycle', () => {
  it('sends on a timer', async () => {
    const tracer = createTracer({ flushIntervalMs: 10 });
    tracer.startTrace().end();
    await vi.waitFor(() => {
      expect(api.requests).toHaveLength(1);
    });
  });

  it('flushes on shutdown, then stops recording', async () => {
    const tracer = createTracer();
    const trace = tracer.startTrace();
    await Promise.all([tracer.shutdown(), tracer.shutdown()]);
    expect(api.traces).toHaveLength(1);
    trace.end();
    await tracer.flush();
    expect(api.traces).toHaveLength(1);
    expect(errors).toMatchObject([{ code: 'dropped' }]);
  });

  it('flushes when the event loop runs empty, and leaves no listener behind', async () => {
    const before = process.listeners('beforeExit');
    const tracer = createTracer({ flushOnExit: true });
    tracer.startTrace().end();
    const added = process.listeners('beforeExit').filter((l) => !before.includes(l));
    expect(added).toHaveLength(1);

    await tracer.shutdown();
    expect(api.traces).toHaveLength(1);
    expect(process.listeners('beforeExit')).toEqual(before);
  });

  it('gives up when the shutdown deadline passes', async () => {
    api.reply = () => ({ status: 503, headers: { 'retry-after': '30' } });
    const tracer = createTracer();
    tracer.startTrace().end();
    const started = performance.now();
    await tracer.shutdown(100);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(errors).toMatchObject([{ code: 'delivery_failed', lostItems: 1 }]);
  });
});

describe('isolation from the host', () => {
  it.each([
    ['no API key', { apiKey: '' }],
    ['a malformed URL', { baseUrl: 'not a url' }],
    ['an unsupported protocol', { baseUrl: 'file:///etc' }],
  ])('does nothing but report with %s', async (_name, options) => {
    const tracer = createTracer(options);
    const trace = tracer.startTrace();
    await expect(trace.span({ name: 's' }, () => Promise.resolve('ok'))).resolves.toBe('ok');
    await tracer.shutdown();
    expect(errors).toMatchObject([{ code: 'disabled' }]);
  });

  it('survives a throwing error handler and hostile values', async () => {
    const tracer = createTracer({
      onError: () => {
        throw new Error('handler bug');
      },
    });
    const hostile = {
      get boom(): never {
        throw new Error('getter bug');
      },
    };
    const trace = tracer.startTrace({ id: 'bad id!', startedAt: new Date(NaN) });
    trace
      .startSpan({ name: '', type: 'llm', input: hostile })
      .end({ inputTokens: -1, outputTokens: NaN, endedAt: new Date(0) });
    await tracer.flush();

    expect(trace.id).toMatch(/^[0-9a-f-]{36}$/);
    const [span] = api.spans;
    expect(span).toMatchObject({ name: 'unnamed', endedAt: span?.['startedAt'] });
    expect(span).not.toHaveProperty('input');
    expect(span).not.toHaveProperty('inputTokens');
  });
});
