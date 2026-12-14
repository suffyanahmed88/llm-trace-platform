import { type IngestBatch, type SpanInput, type TraceInput } from './ingest.schemas.js';

/** A trace we only know about from its spans. Any real trace (version >= 1) replaces it. */
export interface PlaceholderTrace {
  id: string;
  version: 0;
  startedAt: string;
}

export interface MergedBatch {
  traces: (TraceInput | PlaceholderTrace)[];
  spans: SpanInput[];
}

/**
 * Reduces a batch to one row per trace and span, because a single upsert statement cannot touch a
 * row twice. It applies the same rule as the database: the highest version wins, and the first
 * occurrence wins a tie. Spans whose trace is not in the batch contribute a placeholder.
 */
export function mergeBatch(batch: IngestBatch): MergedBatch {
  const spans = highestVersions(batch.spans, (span) => `${span.traceId}:${span.id}`);
  const traces = new Map<string, TraceInput | PlaceholderTrace>(
    highestVersions(batch.traces, (trace) => trace.id).map((trace) => [trace.id, trace]),
  );
  for (const { traceId, startedAt } of spans) {
    const known = traces.get(traceId);
    if (known === undefined || (known.version === 0 && startedAt < known.startedAt)) {
      traces.set(traceId, { id: traceId, version: 0, startedAt });
    }
  }
  return { traces: [...traces.values()], spans };
}

function highestVersions<Item extends { version: number }>(
  items: Item[],
  keyOf: (item: Item) => string,
): Item[] {
  const byKey = new Map<string, Item>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = byKey.get(key);
    if (existing === undefined || item.version > existing.version) byKey.set(key, item);
  }
  return [...byKey.values()];
}
