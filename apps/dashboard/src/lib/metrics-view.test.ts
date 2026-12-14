import type { LlmMetrics } from '@llm-trace/contracts';
import { expect, it } from 'vitest';
import { buildMetricsView } from './metrics-view';

const buckets = ['2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'];

const row = (model: string | null, calls: number, rest: object = {}) => ({
  model,
  calls,
  errors: 0,
  errorRate: 0,
  inputTokens: calls * 10,
  outputTokens: calls,
  costUsd: String(calls / 10),
  unpricedSpans: 0,
  latencyMs: { p50: calls, p95: calls * 2 },
  ...rest,
});

const metrics: LlmMetrics = {
  totals: [row('b', 5, { errors: 1 }), row('a', 5, { costUsd: null, unpricedSpans: 5 })],
  series: [
    { ...row('b', 5, { errors: 1 }), bucketStart: buckets[1] ?? '' },
    { ...row('a', 5, { costUsd: null }), bucketStart: buckets[1] ?? '' },
  ],
};

it('summarises all models and fills empty buckets', () => {
  const view = buildMetricsView(metrics, buckets, undefined);
  expect(view.summary).toEqual({
    calls: 10,
    errorRate: 0.1,
    inputTokens: 100,
    outputTokens: 10,
    costUsd: '0.5',
    unpricedSpans: 5,
  });
  expect(view.tokens[0]?.values).toEqual([0, 100]);
  // No calls means no rate and no latency, rather than zero.
  expect(view.errorRate[0]?.values).toEqual([null, 0.1]);
  expect(view.latency.p95.find((s) => s.name === 'b')?.values).toEqual([null, 10]);
  // Calls without a known price have an unknown cost, also rather than zero.
  expect(view.cost.find((s) => s.name === 'a')?.values).toEqual([0, null]);
});

it('keeps the colour of a model when it is the only one selected', () => {
  const slotOfB = (view: ReturnType<typeof buildMetricsView>) =>
    view.cost.find((series) => series.name === 'b')?.slot;
  const filtered = buildMetricsView(metrics, buckets, 'b');
  expect(filtered.models.map((model) => model.name)).toEqual(['b']);
  expect(slotOfB(filtered)).toBe(slotOfB(buildMetricsView(metrics, buckets, undefined)));
  expect(filtered.summary.calls).toBe(5);
});

it('combines the cost of models beyond the fourth', () => {
  const names = ['m1', 'm2', 'm3', 'm4', 'm5', null];
  const many = {
    totals: names.map((name, i) => row(name, 10 - i)),
    series: names.map((name, i) => ({ ...row(name, 10 - i), bucketStart: buckets[0] ?? '' })),
  };
  const view = buildMetricsView(many, buckets, undefined);
  expect(view.cost.map((series) => series.name)).toEqual(['m1', 'm2', 'm3', 'm4', 'Other models']);
  expect(view.cost.at(-1)?.values[0]).toBeCloseTo(1.1);
  expect(view.latency.p50).toHaveLength(4);
  expect(view.models.at(-1)).toMatchObject({ name: 'No model name', slot: null });
});
