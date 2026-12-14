import { type ErrorReporter, TraceError } from './errors.js';

export interface ExporterOptions {
  url: string;
  apiKey: string;
  flushIntervalMs: number;
  requestTimeoutMs: number;
  maxAttempts: number;
  retryBaseMs: number;
  retryMaxMs: number;
  maxBufferedItems: number;
  maxBufferedBytes: number;
  report: ErrorReporter;
}

export type ItemKind = 'traces' | 'spans';

interface Item {
  sequence: number;
  kind: ItemKind;
  json: string;
  bytes: number;
}

type Outcome = 'sent' | 'rejected' | 'invalid' | 'unreachable';

const MAX_BATCH_ITEMS = 500;
/** The API accepts 1 MiB; this leaves room for the JSON around the items. */
const MAX_BATCH_BYTES = 1024 * 1024 - 1024;
/** Larger items cannot be sent at all. */
export const MAX_ITEM_BYTES = MAX_BATCH_BYTES;

/**
 * Buffers serialized items and sends them one batch at a time. Memory is bounded: the buffer has
 * item and byte limits, and at most one batch is outside it.
 */
export class Exporter {
  /** In arrival order. A newer version of a buffered item replaces it in place. */
  private readonly buffer = new Map<string, Item>();
  private bufferedBytes = 0;
  private sequence = 0;
  private sending: { firstSequence: number; done: Promise<void> } | undefined;
  private readonly abort = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(private readonly options: ExporterOptions) {}

  add(kind: ItemKind, id: string, json: string): void {
    const { maxBufferedItems, maxBufferedBytes, report } = this.options;
    if (this.closed) {
      report(new TraceError('dropped', 'The tracer is shut down', 1));
      return;
    }
    const key = `${kind}:${id}`;
    const previous = this.buffer.get(key);
    const bytes = Buffer.byteLength(json);
    const bufferedBytes = this.bufferedBytes + bytes - (previous?.bytes ?? 0);
    const isFull = previous === undefined && this.buffer.size >= maxBufferedItems;
    if (isFull || bufferedBytes > maxBufferedBytes) {
      report(new TraceError('dropped', 'The trace buffer is full', 1));
      return;
    }
    const sequence = previous?.sequence ?? ++this.sequence;
    this.buffer.set(key, { sequence, kind, json, bytes });
    this.bufferedBytes = bufferedBytes;

    const hasFullBatch = this.buffer.size >= MAX_BATCH_ITEMS || bufferedBytes >= MAX_BATCH_BYTES;
    if (hasFullBatch && this.sending === undefined) {
      void this.flush();
    } else {
      this.schedule();
    }
  }

  /** Resolves once everything recorded before the call is either delivered or given up on. */
  async flush(): Promise<void> {
    const target = this.sequence;
    while (this.oldestPending() <= target) {
      await (this.sending?.done ?? this.sendNextBatch());
    }
  }

  async close(timeoutMs: number): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    const deadline = setTimeout(() => {
      this.abort.abort();
    }, timeoutMs);
    await this.flush();
    clearTimeout(deadline);
  }

  private schedule(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.options.flushIntervalMs);
    // Pending traces must not keep the host process alive; see Tracer for how exit is handled.
    this.timer.unref();
  }

  private oldestPending(): number {
    const [first] = this.buffer.values();
    return this.sending?.firstSequence ?? first?.sequence ?? Infinity;
  }

  private sendNextBatch(): Promise<void> {
    const batch: Item[] = [];
    let bytes = 0;
    for (const [key, item] of this.buffer) {
      // The extra byte is the comma between items.
      bytes += item.bytes + 1;
      if (batch.length === MAX_BATCH_ITEMS || (bytes > MAX_BATCH_BYTES && batch.length > 0)) break;
      batch.push(item);
      this.buffer.delete(key);
      this.bufferedBytes -= item.bytes;
    }
    const done = this.deliver(batch).finally(() => {
      this.sending = undefined;
    });
    this.sending = { firstSequence: batch[0]?.sequence ?? Infinity, done };
    return done;
  }

  private async deliver(batch: Item[]): Promise<void> {
    const outcome = await this.sendWithRetries(batch);
    if (outcome === 'sent') return;
    if (outcome === 'invalid' && batch.length > 1) {
      // The API rejects whole batches. Halving it isolates the bad item and saves the others.
      const middle = Math.ceil(batch.length / 2);
      await this.deliver(batch.slice(0, middle));
      await this.deliver(batch.slice(middle));
      return;
    }
    const reason =
      outcome === 'unreachable' ? 'The API could not be reached' : 'The API rejected the data';
    this.options.report(
      new TraceError('delivery_failed', `${reason}; dropped ${batch.length} item(s)`, batch.length),
    );
  }

  private async sendWithRetries(batch: Item[]): Promise<Outcome> {
    const body = encodeBatch(batch);
    for (let attempt = 1; !this.abort.signal.aborted; attempt++) {
      const result = await this.send(body);
      if (typeof result === 'string') return result;
      if (attempt >= this.options.maxAttempts) break;
      await this.wait(Math.max(result.retryAfterMs, this.backoff(attempt)));
    }
    return 'unreachable';
  }

  private async send(body: string): Promise<Outcome | { retryAfterMs: number }> {
    try {
      const response = await fetch(this.options.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          'content-type': 'application/json',
        },
        body,
        // A redirect could carry the API key to another host.
        redirect: 'error',
        signal: AbortSignal.any([
          this.abort.signal,
          AbortSignal.timeout(this.options.requestTimeoutMs),
        ]),
      });
      await response.body?.cancel();
      if (response.ok) return 'sent';
      if (response.status === 400 || response.status === 413) return 'invalid';
      if (response.status !== 429 && response.status < 500) return 'rejected';
      const retryAfterMs = Number(response.headers.get('retry-after') ?? 0) * 1000;
      return { retryAfterMs: Math.min(retryAfterMs || 0, this.options.retryMaxMs) };
    } catch {
      return { retryAfterMs: 0 };
    }
  }

  /** Exponential, and random over its upper half so that many clients do not retry in step. */
  private backoff(attempt: number): number {
    const ceiling = Math.min(
      this.options.retryBaseMs * 2 ** (attempt - 1),
      this.options.retryMaxMs,
    );
    return ceiling * (0.5 + Math.random() / 2);
  }

  /** Ends early when the shutdown deadline passes. */
  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.abort.signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      // An API outage must not keep the host alive. While closing, the deadline timer does that.
      timer.unref();
      this.abort.signal.addEventListener('abort', finish);
    });
  }
}

function encodeBatch(batch: Item[]): string {
  const join = (kind: ItemKind) =>
    batch.flatMap((item) => (item.kind === kind ? item.json : [])).join(',');
  return `{"traces":[${join('traces')}],"spans":[${join('spans')}]}`;
}
