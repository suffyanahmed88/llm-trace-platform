import type { TraceDetail } from '@llm-trace/contracts';

type SpanNode = TraceDetail['spans'][number];

export interface WaterfallRow {
  span: SpanNode;
  depth: number;
  /** Position on the timeline, in percent of the whole trace. */
  left: number;
  width: number;
}

/** Flattens a span tree into rows, depth first, and places each span on a shared timeline. */
export function layOutWaterfall(roots: SpanNode[]): WaterfallRow[] {
  const rows: { span: SpanNode; depth: number }[] = [];
  const pending = roots.map((span) => ({ span, depth: 0 })).reverse();
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    rows.push(next);
    const { depth } = next;
    pending.push(...next.span.children.map((span) => ({ span, depth: depth + 1 })).reverse());
  }

  const starts = rows.map(({ span }) => Date.parse(span.startedAt));
  const ends = rows.map(({ span }) => Date.parse(span.endedAt ?? span.startedAt));
  const start = starts.reduce((a, b) => Math.min(a, b), Infinity);
  const end = ends.reduce((a, b) => Math.max(a, b), -Infinity);
  const total = Math.max(end - start, 1);

  return rows.map(({ span, depth }, i) => {
    const from = starts[i] ?? start;
    // A span that has not ended runs to the latest moment known for the trace.
    const to = span.endedAt === null ? end : (ends[i] ?? end);
    return {
      span,
      depth,
      left: ((from - start) / total) * 100,
      width: ((to - from) / total) * 100,
    };
  });
}
