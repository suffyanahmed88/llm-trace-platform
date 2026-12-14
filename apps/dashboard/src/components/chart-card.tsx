import type { ReactNode } from 'react';
import { axisTicks } from '@/lib/axis';
import { formatCount, formatDuration, formatPercent, formatUsd } from '@/lib/format';
import type { Series } from '@/lib/metrics-view';
import { SeriesKey } from './series-key';
import { TimeChart } from './time-chart';

const UNITS = {
  usd: { format: formatUsd, minStep: 0, missing: 'Unknown' },
  tokens: { format: formatCount, minStep: 1, missing: 'No data' },
  ms: { format: formatDuration, minStep: 1, missing: 'No data' },
  percent: { format: formatPercent, minStep: 0.01, missing: 'No data' },
} as const;

export interface BucketLabel {
  /** Short, for the axis. */
  short: string;
  /** Complete, for the tooltip and the table. */
  full: string;
}

interface ChartCardProps {
  title: string;
  kind: 'bars' | 'lines';
  unit: keyof typeof UNITS;
  buckets: BucketLabel[];
  series: Series[];
  actions?: ReactNode;
}

/**
 * A chart with its legend and the same data as a table. Everything is formatted here, on the
 * server, so the browser only receives the code that draws and the labels to draw.
 */
export function ChartCard({ title, kind, unit, buckets, series, actions }: ChartCardProps) {
  const { format, minStep, missing } = UNITS[unit];
  const totals = buckets.map((_, i) =>
    series.reduce((sum, { values }) => sum + (values[i] ?? 0), 0),
  );
  const peaks =
    kind === 'bars' ? totals : series.flatMap(({ values }) => values.map((v) => v ?? 0));
  const ticks = axisTicks(Math.max(0, ...peaks), minStep);
  const labelled = series.map((item) => ({
    ...item,
    labels: item.values.map((value) => (value === null ? missing : format(value))),
  }));

  return (
    <section className="card min-w-0 space-y-3 p-4" aria-label={title}>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {actions}
      </div>
      <TimeChart
        label={title}
        kind={kind}
        ticks={ticks.map((value) => ({ value, label: format(value) }))}
        buckets={buckets}
        series={labelled}
        totals={kind === 'bars' && series.length > 1 ? totals.map(format) : null}
      />
      {series.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
          {series.map(({ name, slot }) => (
            <li key={name} className="flex items-center gap-2">
              <SeriesKey slot={slot} />
              {name}
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary className="cursor-pointer text-muted">Show as table</summary>
        <div
          className="mt-2 max-h-72 overflow-auto"
          tabIndex={0}
          role="region"
          aria-label={`${title} data`}
        >
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                {series.map(({ name }) => (
                  <th key={name} scope="col" className="text-right">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {buckets.map((bucket, i) => (
                <tr key={bucket.full}>
                  <th scope="row" className="whitespace-nowrap">
                    {bucket.full}
                  </th>
                  {labelled.map(({ name, labels }) => (
                    <td key={name} className="text-right whitespace-nowrap">
                      {labels[i]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
