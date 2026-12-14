import { randomUUID } from 'node:crypto';
import { type ErrorReporter, safeReporter, TraceError } from './errors.js';
import { Exporter, type ItemKind, MAX_ITEM_BYTES } from './exporter.js';
import { cleanText, isTokenCount, isValidId, type Json, toJson } from './sanitize.js';

export type SpanType = 'llm' | 'tool' | 'retrieval' | 'generic';
const SPAN_TYPES = new Set<SpanType | undefined>(['llm', 'tool', 'retrieval', 'generic']);

export type Metadata = Record<string, unknown>;

/** The values that can hold prompts, completions or other user content. */
export type PayloadField = 'input' | 'output' | 'error';

export interface TracerOptions {
  /** For example https://traces.example.com */
  baseUrl: string;
  /** A project API key (ltp_...). */
  apiKey: string;
  /** Applied to every trace that does not set its own. */
  environment?: string;
  /** False leaves out inputs, outputs and error messages. Default: true. */
  capturePayloads?: boolean;
  /** Returns what to send instead of a payload. If it throws, the payload is left out. */
  redact?: (value: unknown, context: { field: PayloadField; spanName: string }) => unknown;
  /** Receives every problem the SDK has. Default: one console.warn per kind of problem. */
  onError?: ErrorReporter;
  /** How long items wait to be sent together. Default: 1000. */
  flushIntervalMs?: number;
  /** Default: 10000. */
  requestTimeoutMs?: number;
  /** Attempts per batch before it is dropped. Default: 8, which takes about a minute. */
  maxAttempts?: number;
  /** Delay before the first retry; it doubles up to 30 seconds. Default: 500. */
  retryBaseMs?: number;
  /** New items are dropped beyond these limits. Defaults: 5000 items, 16 MiB. */
  maxBufferedItems?: number;
  maxBufferedBytes?: number;
  /** Send what is buffered when the event loop runs empty. Default: true. */
  flushOnExit?: boolean;
}

export interface TraceOptions {
  id?: string;
  name?: string;
  environment?: string;
  userId?: string;
  sessionId?: string;
  metadata?: Metadata;
  startedAt?: Date;
}

export interface SpanOptions {
  id?: string;
  name: string;
  /** Default: generic. */
  type?: SpanType;
  /** LLM spans only. */
  model?: string;
  input?: unknown;
  metadata?: Metadata;
  startedAt?: Date;
}

export interface EndOptions {
  endedAt?: Date;
}

export interface SpanResult extends EndOptions {
  output?: unknown;
  /** LLM spans only, like the token counts. Set it if the provider reports a more exact name. */
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  metadata?: Metadata;
}

type RecordFields = Record<string, Json | undefined>;

/** What traces and spans need from their tracer. */
interface Context {
  readonly options: TracerOptions;
  readonly report: ErrorReporter;
  record(kind: ItemKind, id: string, fields: RecordFields): void;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

/**
 * Records traces and sends them in the background. No method throws or rejects: problems go to
 * `onError`, and the host application continues as if tracing were not there.
 */
export class Tracer {
  private readonly context: Context;
  private readonly exporter: Exporter | undefined;
  private readonly onExit = () => void this.shutdown();
  private closing: Promise<void> | undefined;

  constructor(options: TracerOptions) {
    const report = safeReporter(options.onError);
    this.exporter = createExporter(options, report);
    this.context = { options, report, record: this.record.bind(this) };
    if (this.exporter && options.flushOnExit !== false) process.once('beforeExit', this.onExit);
  }

  startTrace(options: TraceOptions = {}): Trace {
    return new Trace(this.context, options);
  }

  /** Waits until everything recorded so far is delivered or given up on. */
  async flush(): Promise<void> {
    await this.exporter?.flush();
  }

  /**
   * Sends what is buffered, giving up after `timeoutMs`, and stops recording. Call it before
   * `process.exit()` and in signal handlers, which the SDK does not install itself.
   */
  shutdown(timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS): Promise<void> {
    process.removeListener('beforeExit', this.onExit);
    this.closing ??= this.exporter?.close(timeoutMs) ?? Promise.resolve();
    return this.closing;
  }

  private record(kind: ItemKind, id: string, fields: RecordFields): void {
    let json = JSON.stringify(fields);
    if (Buffer.byteLength(json) > MAX_ITEM_BYTES) {
      this.context.report(
        new TraceError(
          'payload_omitted',
          'A trace or span is too large; its payloads were left out',
        ),
      );
      // JSON.stringify leaves out fields that are undefined.
      json = JSON.stringify({
        ...fields,
        input: undefined,
        output: undefined,
        metadata: { payloadOmitted: 'too large' },
      });
    }
    this.exporter?.add(kind, id, json);
  }
}

/** One unit of work, such as a user request. Create spans from it and call `end` when it is done. */
export class Trace {
  readonly id: string;
  private readonly item: VersionedItem;

  constructor(
    private readonly context: Context,
    options: TraceOptions,
  ) {
    this.id = validId(context, options.id);
    this.item = new VersionedItem(context, 'traces', this.id, options.startedAt, {
      id: this.id,
      name: cleanText(options.name, 200),
      environment: cleanText(options.environment ?? context.options.environment, 100),
      userId: cleanText(options.userId, 200),
      sessionId: cleanText(options.sessionId, 200),
      metadata: metadataJson(context, options.metadata),
    });
  }

  startSpan(options: SpanOptions): Span {
    return new Span(this.context, this.id, undefined, options);
  }

  /** See `Span.span`. */
  span<T>(options: SpanOptions, work: (span: Span) => Promise<T>): Promise<T> {
    return runInSpan(this.startSpan(options), work);
  }

  end(options: EndOptions = {}): void {
    this.item.end(options.endedAt, {});
  }
}

export class Span {
  readonly id: string;
  private readonly item: VersionedItem;
  private readonly name: string;
  private readonly isLlm: boolean;

  constructor(
    private readonly context: Context,
    private readonly traceId: string,
    parentSpanId: string | undefined,
    options: SpanOptions,
  ) {
    this.id = validId(context, options.id);
    this.name = cleanText(options.name, 200) ?? 'unnamed';
    this.isLlm = options.type === 'llm';
    this.item = new VersionedItem(context, 'spans', `${traceId}:${this.id}`, options.startedAt, {
      id: this.id,
      traceId,
      parentSpanId,
      type: SPAN_TYPES.has(options.type) ? options.type : 'generic',
      name: this.name,
      model: this.isLlm ? cleanText(options.model, 200) : undefined,
      input: this.payload('input', options.input),
      metadata: metadataJson(context, options.metadata),
    });
  }

  /** Starts a child of this span. */
  startSpan(options: SpanOptions): Span {
    return new Span(this.context, this.traceId, this.id, options);
  }

  /**
   * Runs `work` in a child span. The span ends with the result as its output, unless `work` ended
   * it first, and fails if `work` throws. The result or error is passed on to the caller.
   */
  span<T>(options: SpanOptions, work: (span: Span) => Promise<T>): Promise<T> {
    return runInSpan(this.startSpan(options), work);
  }

  /** Only the first call to `end` or `fail` counts. */
  end(result: SpanResult = {}): void {
    this.item.end(result.endedAt, this.resultFields(result));
  }

  fail(error: unknown, result: SpanResult = {}): void {
    this.item.end(result.endedAt, {
      ...this.resultFields(result),
      status: 'error',
      statusMessage: this.errorMessage(error),
    });
  }

  private resultFields(result: SpanResult): RecordFields {
    const fields: RecordFields = {
      output: this.payload('output', result.output),
      metadata: metadataJson(this.context, result.metadata),
    };
    if (this.isLlm) {
      fields['model'] = cleanText(result.model, 200);
      fields['inputTokens'] = this.tokens(result.inputTokens);
      fields['outputTokens'] = this.tokens(result.outputTokens);
    }
    return fields;
  }

  private errorMessage(error: unknown): string | undefined {
    const message = error instanceof Error ? error.message : error;
    const sent = this.payload('error', message);
    if (sent !== undefined && sent !== null) {
      return cleanText(typeof sent === 'string' ? sent : JSON.stringify(sent), 2000);
    }
    // The kind of error is still useful and holds no user content.
    return error instanceof Error ? cleanText(error.name, 2000) : undefined;
  }

  private payload(field: PayloadField, value: unknown): Json | undefined {
    const { capturePayloads, redact } = this.context.options;
    if (value === undefined || capturePayloads === false) return undefined;
    try {
      return toJson(redact ? redact(value, { field, spanName: this.name }) : value);
    } catch {
      // Fail closed: never fall back to the unredacted value.
      const message = `The ${field} of a span could not be redacted or serialized`;
      this.context.report(new TraceError('payload_omitted', message));
      return undefined;
    }
  }

  private tokens(count: number | undefined): number | undefined {
    if (count === undefined || isTokenCount(count)) return count;
    this.context.report(new TraceError('invalid_value', 'Ignored an invalid token count'));
    return undefined;
  }
}

/** Sends the full state of one trace or span each time it changes, with an increasing version. */
class VersionedItem {
  private version = 0;
  private ended = false;
  private readonly startedAt: Date;
  /** Measured on the monotonic clock, so a clock adjustment cannot produce a negative duration. */
  private readonly startTick = performance.now();

  constructor(
    private readonly context: Context,
    private readonly kind: ItemKind,
    private readonly key: string,
    startedAt: Date | undefined,
    private fields: RecordFields,
  ) {
    this.startedAt = validDate(startedAt) ?? new Date();
    this.record({ startedAt: this.startedAt.toISOString() });
  }

  end(endedAt: Date | undefined, changes: RecordFields): void {
    if (this.ended) return;
    this.ended = true;
    const measured = this.startedAt.getTime() + Math.round(performance.now() - this.startTick);
    const end = Math.max(validDate(endedAt)?.getTime() ?? measured, this.startedAt.getTime());
    this.record({ ...changes, endedAt: new Date(end).toISOString() });
  }

  private record(changes: RecordFields): void {
    for (const [name, value] of Object.entries(changes)) {
      if (value !== undefined) this.fields[name] = value;
    }
    this.version += 1;
    this.context.record(this.kind, this.key, { ...this.fields, version: this.version });
  }
}

async function runInSpan<T>(span: Span, work: (span: Span) => Promise<T>): Promise<T> {
  try {
    const result = await work(span);
    span.end({ output: result });
    return result;
  } catch (error) {
    span.fail(error);
    throw error;
  }
}

function createExporter(options: TracerOptions, report: ErrorReporter): Exporter | undefined {
  const url = ingestUrl(options.baseUrl);
  if (url === undefined || !options.apiKey) {
    report(new TraceError('disabled', 'Tracing is off: baseUrl or apiKey is missing or invalid'));
    return undefined;
  }
  return new Exporter({
    url,
    apiKey: options.apiKey,
    flushIntervalMs: options.flushIntervalMs ?? 1_000,
    requestTimeoutMs: options.requestTimeoutMs ?? 10_000,
    maxAttempts: options.maxAttempts ?? 8,
    retryBaseMs: options.retryBaseMs ?? 500,
    retryMaxMs: 30_000,
    maxBufferedItems: options.maxBufferedItems ?? 5_000,
    maxBufferedBytes: options.maxBufferedBytes ?? 16 * 1024 * 1024,
    report,
  });
}

function ingestUrl(baseUrl: string): string | undefined {
  const base = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
  if (base?.protocol !== 'http:' && base?.protocol !== 'https:') return undefined;
  return `${base.origin}${base.pathname.replace(/\/$/, '')}/v1/ingest`;
}

function validId(context: Context, id: string | undefined): string {
  if (id !== undefined) {
    if (isValidId(id)) return id;
    context.report(new TraceError('invalid_value', 'Replaced an invalid ID with a generated one'));
  }
  return randomUUID();
}

const MIN_TIME = Date.UTC(2000, 0, 1);
const MAX_TIME = Date.UTC(2100, 0, 1);

/** Undefined for dates the API would reject. */
function validDate(date: Date | undefined): Date | undefined {
  // JavaScript callers may pass something else.
  const time = date instanceof Date ? date.getTime() : NaN;
  return time >= MIN_TIME && time < MAX_TIME ? date : undefined;
}

function metadataJson(context: Context, metadata: Metadata | undefined): Json | undefined {
  if (metadata === undefined) return undefined;
  try {
    const json = toJson(metadata);
    if (typeof json === 'object' && json !== null && !Array.isArray(json)) return json;
  } catch {
    // Reported below.
  }
  context.report(new TraceError('payload_omitted', 'Metadata is not a serializable object'));
  return undefined;
}
