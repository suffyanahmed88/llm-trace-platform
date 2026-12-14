import type { TraceDetail } from '@llm-trace/contracts';
import { expect, it } from 'vitest';
import { layOutWaterfall } from './waterfall';

type SpanNode = TraceDetail['spans'][number];

const node = (
  id: string,
  from: number,
  to: number | null,
  children: SpanNode[] = [],
): SpanNode => ({
  id,
  parentSpanId: null,
  type: 'generic',
  name: id,
  status: 'ok',
  statusMessage: null,
  startedAt: new Date(from).toISOString(),
  endedAt: to === null ? null : new Date(to).toISOString(),
  durationMs: to === null ? null : to - from,
  model: null,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  children,
});

const summary = (roots: SpanNode[]) =>
  layOutWaterfall(roots).map((row) => [row.span.id, row.depth, row.left, row.width]);

it('lists spans depth first and scales them to the whole trace', () => {
  const roots = [
    node('root', 0, 1000, [node('a', 100, 300, [node('a1', 200, 300)]), node('b', 500, 1000)]),
    node('late', 1500, 2000),
  ];
  expect(summary(roots)).toEqual([
    ['root', 0, 0, 50],
    ['a', 1, 5, 10],
    ['a1', 2, 10, 5],
    ['b', 1, 25, 25],
    ['late', 0, 75, 25],
  ]);
});

it('extends an unfinished span to the end of the trace', () => {
  expect(summary([node('running', 0, null), node('done', 0, 400)])).toEqual([
    ['running', 0, 0, 100],
    ['done', 0, 0, 100],
  ]);
});

it('copes with empty and instantaneous traces', () => {
  expect(summary([])).toEqual([]);
  expect(summary([node('x', 5, 5)])).toEqual([['x', 0, 0, 0]]);
});
