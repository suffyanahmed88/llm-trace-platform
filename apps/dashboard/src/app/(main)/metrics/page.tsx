import type { LlmMetrics } from '@llm-trace/contracts';
import type { Metadata } from 'next';
import Form from 'next/form';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { type BucketLabel, ChartCard } from '@/components/chart-card';
import { Cost } from '@/components/cost';
import { SeriesKey } from '@/components/series-key';
import { EmptyState, FailureState } from '@/components/states';
import { getLlmMetrics } from '@/lib/api';
import { formatCount, formatDuration, formatInteger, formatPercent } from '@/lib/format';
import { buildMetricsView, type MetricsView, modelName } from '@/lib/metrics-view';
import { readParams } from '@/lib/search-params';
import { bucketWindow, isRange, RANGES, type RangeKey } from '@/lib/time-range';

export const metadata: Metadata = { title: 'Metrics' };

interface Filters {
  range: RangeKey;
  model: string | undefined;
  latency: 'p50' | 'p95';
}

export default async function MetricsPage({ searchParams }: PageProps<'/metrics'>) {
  const params = readParams(await searchParams, ['range', 'model', 'latency']);
  const filters: Filters = {
    range: isRange(params.range) ? params.range : '7d',
    model: params.model,
    latency: params.latency === 'p50' ? 'p50' : 'p95',
  };
  const { bucket, starts, to } = bucketWindow(filters.range);
  const result = await getLlmMetrics({ from: starts[0], to, bucket });
  return (
    <>
      <h1 className="text-xl font-semibold">Metrics</h1>
      <MetricsFilters filters={filters} models={result.ok ? result.data.totals : []} />
      {result.ok ? (
        <Metrics metrics={result.data} buckets={starts} filters={filters} />
      ) : (
        <FailureState result={result} />
      )}
    </>
  );
}

interface MetricsFiltersProps {
  filters: Filters;
  models: LlmMetrics['totals'];
}

function MetricsFilters({ filters, models }: MetricsFiltersProps) {
  const names = new Set(models.map((row) => modelName(row.model)));
  if (filters.model !== undefined) names.add(filters.model);
  return (
    <Form
      action="/metrics"
      key={JSON.stringify(filters)}
      className="card grid grid-cols-2 items-end gap-3 p-4 md:grid-cols-4"
    >
      <label className="space-y-1">
        <span className="text-muted">Time range</span>
        <select name="range" defaultValue={filters.range} className="field">
          {Object.entries(RANGES).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1">
        <span className="text-muted">Model</span>
        <select name="model" defaultValue={filters.model ?? ''} className="field">
          <option value="">All models</option>
          {[...names].sort().map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <input type="hidden" name="latency" value={filters.latency} />
      <button type="submit" className="button col-span-2 md:col-span-1">
        Apply filters
      </button>
    </Form>
  );
}

interface MetricsProps {
  metrics: LlmMetrics;
  buckets: string[];
  filters: Filters;
}

function Metrics({ metrics, buckets, filters }: MetricsProps) {
  const view = buildMetricsView(metrics, buckets, filters.model);
  if (view.summary.calls === 0) {
    return (
      <EmptyState title="No model calls in this time range">
        Metrics are built from spans of type “llm”. Try a longer range or another model.
      </EmptyState>
    );
  }
  const labels = bucketLabels(buckets, RANGES[filters.range].bucket);
  return (
    <>
      <Summary summary={view.summary} />
      <div className="grid gap-6 lg:grid-cols-2">
        <ChartCard
          title="Cost by model"
          kind="bars"
          unit="usd"
          buckets={labels}
          series={view.cost}
        />
        <ChartCard title="Tokens" kind="bars" unit="tokens" buckets={labels} series={view.tokens} />
        <ChartCard
          title={`Latency by model, ${filters.latency}`}
          kind="lines"
          unit="ms"
          buckets={labels}
          series={view.latency[filters.latency]}
          actions={<LatencySwitch filters={filters} />}
        />
        <ChartCard
          title="Error rate"
          kind="lines"
          unit="percent"
          buckets={labels}
          series={view.errorRate}
        />
      </div>
      <ModelTable models={view.models} />
      <p className="text-muted">Times are in UTC. The newest point is still filling up.</p>
    </>
  );
}

function bucketLabels(buckets: string[], bucket: 'minute' | 'hour' | 'day'): BucketLabel[] {
  const date: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
  const formatter = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  const short = formatter(bucket === 'day' ? date : time);
  const full = formatter(bucket === 'day' ? date : { ...date, ...time });
  return buckets.map((iso) => {
    const start = new Date(iso);
    return { short: short.format(start), full: full.format(start) };
  });
}

function LatencySwitch({ filters }: { filters: Filters }) {
  return (
    <div role="group" aria-label="Percentile" className="flex gap-1">
      {(['p50', 'p95'] as const).map((latency) => (
        <Link
          key={latency}
          href={{
            pathname: '/metrics',
            query: {
              range: filters.range,
              latency,
              ...(filters.model !== undefined && { model: filters.model }),
            },
          }}
          scroll={false}
          prefetch={false}
          aria-current={latency === filters.latency ? 'true' : undefined}
          className="rounded-md px-3 py-1 text-muted hover:bg-hover aria-[current]:bg-hover aria-[current]:font-medium aria-[current]:text-ink"
        >
          {latency}
        </Link>
      ))}
    </div>
  );
}

function Summary({ summary }: { summary: MetricsView['summary'] }) {
  const { calls, errorRate, inputTokens, outputTokens, costUsd, unpricedSpans } = summary;
  const tiles: [label: string, value: ReactNode, note: string][] = [
    [
      'Cost',
      <Cost key="cost" costUsd={costUsd} unpricedSpans={unpricedSpans} />,
      unpricedSpans === 0
        ? 'All calls have a price'
        : `${formatInteger(unpricedSpans)} calls without a price`,
    ],
    ['Model calls', formatCount(calls), 'Spans of type “llm”'],
    ['Error rate', formatPercent(errorRate), 'Failed calls out of all calls'],
    [
      'Tokens',
      formatCount(inputTokens + outputTokens),
      `${formatCount(inputTokens)} in, ${formatCount(outputTokens)} out`,
    ],
  ];
  return (
    <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
      {tiles.map(([label, value, note]) => (
        <div key={label} className="card p-4">
          <dt className="text-muted">{label}</dt>
          <dd className="my-1 text-2xl font-semibold">{value}</dd>
          <dd className="text-xs text-muted">{note}</dd>
        </div>
      ))}
    </dl>
  );
}

function ModelTable({ models }: { models: MetricsView['models'] }) {
  const columns = ['Calls', 'Error rate', 'p50', 'p95', 'Tokens in', 'Tokens out', 'Cost'];
  return (
    <section className="space-y-2">
      <h2 id="models" className="font-semibold">
        Models
      </h2>
      <div className="card overflow-x-auto" tabIndex={0} role="region" aria-labelledby="models">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Model</th>
              {columns.map((label) => (
                <th key={label} scope="col" className="text-right">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="[&_td]:text-right [&_td]:whitespace-nowrap">
            {models.map((row) => (
              <tr key={row.name}>
                <th scope="row">
                  <span className="flex items-center gap-2">
                    <SeriesKey slot={row.slot} />
                    {row.name}
                  </span>
                </th>
                <td>{formatInteger(row.calls)}</td>
                <td>{formatPercent(row.errorRate)}</td>
                <td>{row.latencyMs === null ? 'No data' : formatDuration(row.latencyMs.p50)}</td>
                <td>{row.latencyMs === null ? 'No data' : formatDuration(row.latencyMs.p95)}</td>
                <td>{formatCount(row.inputTokens)}</td>
                <td>{formatCount(row.outputTokens)}</td>
                <td>
                  <Cost costUsd={row.costUsd} unpricedSpans={row.unpricedSpans} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
