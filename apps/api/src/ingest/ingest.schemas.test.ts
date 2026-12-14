import { jsonProblem } from '@llm-trace/contracts';
import { describe, expect, it } from 'vitest';
import { ingestBatchSchema } from './ingest.schemas.js';

const span = {
  id: 's1',
  traceId: 't1',
  type: 'llm',
  name: 'completion',
  startedAt: '2026-01-01T00:00:00Z',
};

const issuePaths = (batch: unknown) =>
  ingestBatchSchema.safeParse(batch).error?.issues.map((issue) => issue.path.join('.'));

describe('ingest batch', () => {
  it('applies defaults and normalises timestamps to UTC milliseconds', () => {
    const startedAt = '2026-01-01T05:30:00.123456+05:30';
    const batch = ingestBatchSchema.parse({ spans: [{ ...span, startedAt }] });
    expect(batch.traces).toEqual([]);
    expect(batch.spans[0]).toMatchObject({
      version: 1,
      status: 'ok',
      startedAt: '2026-01-01T00:00:00.123Z',
    });
  });

  it.each([
    ['an ID with a separator', { id: 'a:b' }, 'spans.0.id'],
    ['an end before the start', { endedAt: '2025-12-31T23:59:59Z' }, 'spans.0.endedAt'],
    ['a span that is its own parent', { parentSpanId: 's1' }, 'spans.0.parentSpanId'],
    ['negative tokens', { inputTokens: -1 }, 'spans.0.inputTokens'],
    ['version 0, which marks placeholders', { version: 0 }, 'spans.0.version'],
    ['a null character in the output', { output: { a: ['\u0000'] } }, 'spans.0.output'],
    ['a client-supplied project', { projectId: 'x' }, 'spans.0'],
    ['a model on a tool span', { type: 'tool', model: 'm' }, 'spans.0'],
  ])('rejects %s', (_name, override, path) => {
    expect(issuePaths({ spans: [{ ...span, ...override }] })).toEqual([path]);
  });

  it('bounds the number of items', () => {
    const spans = (length: number) => Array.from({ length }, (_, i) => ({ ...span, id: `s${i}` }));
    const trace = { id: 't1', startedAt: span.startedAt };
    expect(issuePaths({})).toEqual(['']);
    expect(issuePaths({ spans: spans(500) })).toBeUndefined();
    expect(issuePaths({ traces: [trace], spans: spans(500) })).toEqual(['']);
  });
});

describe('jsonProblem', () => {
  const nested = (depth: number): unknown =>
    JSON.parse('['.repeat(depth) + ']'.repeat(depth)) as unknown;

  it('accepts ordinary JSON, including an escaped backslash that looks like a null', () => {
    expect(jsonProblem({ text: '\\u0000', list: [1, null, true, 'emoji \u{1F600}'] })).toBe(
      undefined,
    );
  });

  it('finds unstorable keys and unpaired surrogates', () => {
    expect(jsonProblem({ 'a\u0000': 1 })).toMatch(/null characters/);
    expect(jsonProblem(['\ud800'])).toMatch(/surrogates/);
  });

  it('bounds nesting without overflowing the stack', () => {
    expect(jsonProblem(nested(64))).toBeUndefined();
    expect(jsonProblem(nested(5_000))).toMatch(/nested/);
  });
});
