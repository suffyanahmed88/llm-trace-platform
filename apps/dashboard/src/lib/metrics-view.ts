import type { LlmMetrics } from '@llm-trace/contracts';
import { sumUsd } from './format';

type Totals = LlmMetrics['totals'][number];
type Point = LlmMetrics['series'][number];

export interface Series {
  name: string;
  /** Index into the chart palette; null is the neutral colour of "Other models". */
  slot: number | null;
  /** One value per bucket; null if it is unknown or was not measured. */
  values: (number | null)[];
}

export interface MetricsView {
  summary: {
    calls: number;
    errorRate: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: string | null;
    unpricedSpans: number;
  };
  models: (Totals & { name: string; slot: number | null })[];
  cost: Series[];
  tokens: Series[];
  errorRate: Series[];
  latency: Record<'p50' | 'p95', Series[]>;
}

/** More lines or stacked colours than this cannot be told apart reliably. */
const MAX_COLORED_MODELS = 4;

export const modelName = (model: string | null): string => model ?? 'No model name';

const sum = <T>(items: T[], value: (item: T) => number): number =>
  items.reduce((total, item) => total + value(item), 0);

/**
 * Turns one API response into everything the metrics page shows. The filter is applied here, not by
 * the API, so that a model keeps its colour when it is the only one selected.
 */
export function buildMetricsView(
  metrics: LlmMetrics,
  buckets: string[],
  selected: string | undefined,
): MetricsView {
  const slots = assignSlots(metrics.totals);
  const isSelected = (row: { model: string | null }) =>
    selected === undefined || modelName(row.model) === selected;
  const totals = metrics.totals.filter(isSelected);
  const points = metrics.series.filter(isSelected);

  const perBucket = <T>(rows: Point[], value: (rows: Point[]) => T): T[] => {
    const byBucket = Map.groupBy(rows, (row) => row.bucketStart);
    return buckets.map((bucket) => value(byBucket.get(bucket) ?? []));
  };
  const models = totals
    .map((row) => ({ ...row, name: modelName(row.model), slot: slots.get(row.model) ?? null }))
    .sort((a, b) => b.calls - a.calls);

  const colored = models.filter((model) => model.slot !== null);
  const pointsOf = (model: string | null) => points.filter((point) => point.model === model);
  // Nothing happened: zero. Something happened and no cost is known: unknown.
  const costOf = (rows: Point[]) =>
    rows.length > 0 && rows.every((row) => row.costUsd === null)
      ? null
      : sum(rows, (row) => Number(row.costUsd ?? 0));

  const cost: Series[] = colored.map(({ model, name, slot }) => ({
    name,
    slot,
    values: perBucket(pointsOf(model), costOf),
  }));
  const others = points.filter((point) => !slots.has(point.model));
  if (others.length > 0) {
    cost.push({ name: 'Other models', slot: null, values: perBucket(others, costOf) });
  }

  // Percentiles of several models or buckets cannot be combined, so each model has its own line.
  const latency = (percentile: 'p50' | 'p95'): Series[] =>
    colored.map(({ model, name, slot }) => ({
      name,
      slot,
      values: perBucket(pointsOf(model), ([row]) => row?.latencyMs?.[percentile] ?? null),
    }));

  const calls = sum(totals, (row) => row.calls);
  return {
    summary: {
      calls,
      errorRate: calls === 0 ? 0 : sum(totals, (row) => row.errors) / calls,
      inputTokens: sum(totals, (row) => row.inputTokens),
      outputTokens: sum(totals, (row) => row.outputTokens),
      costUsd: sumUsd(totals.map((row) => row.costUsd)),
      unpricedSpans: sum(totals, (row) => row.unpricedSpans),
    },
    models,
    cost,
    tokens: [
      {
        name: 'Input',
        slot: 0,
        values: perBucket(points, (rows) => sum(rows, (row) => row.inputTokens)),
      },
      {
        name: 'Output',
        slot: 1,
        values: perBucket(points, (rows) => sum(rows, (row) => row.outputTokens)),
      },
    ],
    errorRate: [
      {
        name: 'Error rate',
        slot: 0,
        values: perBucket(points, (rows) =>
          rows.length === 0 ? null : sum(rows, (r) => r.errors) / sum(rows, (r) => r.calls),
        ),
      },
    ],
    latency: { p50: latency('p50'), p95: latency('p95') },
  };
}

/** The busiest models get a colour each, handed out by name so that it does not follow the rank. */
function assignSlots(totals: Totals[]): Map<string | null, number> {
  const busiest = [...totals].sort((a, b) => b.calls - a.calls).slice(0, MAX_COLORED_MODELS);
  const names = busiest.map((row) => row.model);
  names.sort((a, b) => modelName(a).localeCompare(modelName(b)));
  return new Map(names.map((model, slot) => [model, slot]));
}
