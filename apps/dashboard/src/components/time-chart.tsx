'use client';

import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import type { Series } from '@/lib/metrics-view';
import type { BucketLabel } from './chart-card';
import { SeriesKey, seriesColor } from './series-key';

interface LabelledSeries extends Series {
  labels: string[];
}

interface TimeChartProps {
  label: string;
  kind: 'bars' | 'lines';
  /** From zero to the top of the axis. */
  ticks: { value: number; label: string }[];
  buckets: BucketLabel[];
  series: LabelledSeries[];
  totals: string[] | null;
}

interface Plot {
  left: number;
  right: number;
  bottom: number;
  /** Horizontal space of one bucket. */
  band: number;
  x: (bucket: number) => number;
  y: (value: number) => number;
}

const HEIGHT = 208;
const TOP = 10;
const BOTTOM = HEIGHT - 24;
const RIGHT_MARGIN = 20;
const CHARACTER_WIDTH = 7;
const X_LABEL_SPACING = 56;
const MAX_BAR_WIDTH = 24;
const GAP = 2;
const MAX_POINTS_WITH_MARKERS = 31;

/** Bars or lines over time, with a tooltip that follows the pointer or the arrow keys. */
export function TimeChart({ label, kind, ticks, buckets, series, totals }: TimeChartProps) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(520);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    if (container.current === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
    observer.observe(container.current);
    return () => {
      observer.disconnect();
    };
  }, []);

  const last = buckets.length - 1;
  const top = ticks.at(-1)?.value ?? 0;
  const left = 14 + Math.max(...ticks.map((tick) => tick.label.length)) * CHARACTER_WIDTH;
  const right = Math.max(width - RIGHT_MARGIN, left + 1);
  const band = (right - left) / buckets.length;
  const plot: Plot = {
    left,
    right,
    bottom: BOTTOM,
    band,
    x: (bucket) => left + (bucket + 0.5) * band,
    y: (value) => BOTTOM - (top === 0 ? 0 : (value / top) * (BOTTOM - TOP)),
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const offset = event.clientX - event.currentTarget.getBoundingClientRect().left;
    setActive(clamp(Math.floor((offset - left) / band), 0, last));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const current = active ?? last;
    const target = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: last }[
      event.key
    ];
    if (target === undefined) return;
    event.preventDefault();
    setActive(clamp(target, 0, last));
  };

  const described = active ?? last;
  const values = series.map((item) => `${item.name} ${item.labels[described] ?? ''}`).join(', ');
  return (
    <div
      ref={container}
      className="relative touch-pan-y"
      // A slider is the closest role to "move through the points in time and hear the values".
      role="slider"
      tabIndex={0}
      aria-label={`${label}, point in time`}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={described}
      aria-valuetext={`${buckets[described]?.full ?? ''}: ${values}`}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        setActive(null);
      }}
      onFocus={() => {
        setActive((current) => current ?? last);
      }}
      onBlur={() => {
        setActive(null);
      }}
      onKeyDown={onKeyDown}
    >
      <svg width="100%" height={HEIGHT} aria-hidden="true" className="block text-xs">
        <Axes plot={plot} ticks={ticks} buckets={buckets} />
        {active !== null && (
          <line x1={plot.x(active)} x2={plot.x(active)} y1={TOP} y2={BOTTOM} stroke="var(--axis)" />
        )}
        {kind === 'bars' ? (
          <Bars plot={plot} series={series} active={active} count={buckets.length} />
        ) : (
          series.map((item) => <Line key={item.name} plot={plot} series={item} active={active} />)
        )}
      </svg>
      {active !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 w-max max-w-64 rounded-md border border-line bg-surface p-2 text-xs shadow-md"
          style={
            plot.x(active) < width / 2
              ? { left: plot.x(active) + 12 }
              : { right: width - plot.x(active) + 12 }
          }
        >
          <p className="mb-1 text-muted">{buckets[active]?.full}</p>
          {series.map(({ name, slot, labels }) => (
            <p key={name} className="flex items-center gap-2">
              <SeriesKey slot={slot} />
              <span className="truncate text-muted">{name}</span>
              <span className="ml-auto pl-2 font-medium tabular-nums">{labels[active]}</span>
            </p>
          ))}
          {totals !== null && (
            <p className="mt-1 flex justify-between border-t border-line pt-1">
              <span className="text-muted">Total</span>
              <span className="font-medium tabular-nums">{totals[active]}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

function Axes({
  plot,
  ticks,
  buckets,
}: { plot: Plot } & Pick<TimeChartProps, 'ticks' | 'buckets'>) {
  // Counted from the newest bucket, which always keeps its label.
  const every = Math.ceil(X_LABEL_SPACING / plot.band);
  return (
    <g fill="var(--muted)">
      {ticks.map(({ value, label }) => (
        <g key={value}>
          <line
            x1={plot.left}
            x2={plot.right}
            y1={plot.y(value)}
            y2={plot.y(value)}
            stroke={value === 0 ? 'var(--axis)' : 'var(--line)'}
          />
          <text x={plot.left - 8} y={plot.y(value)} dy="0.32em" textAnchor="end">
            {label}
          </text>
        </g>
      ))}
      {buckets.map((bucket, i) =>
        (buckets.length - 1 - i) % every === 0 ? (
          <text key={bucket.full} x={plot.x(i)} y={plot.bottom + 17} textAnchor="middle">
            {bucket.short}
          </text>
        ) : null,
      )}
    </g>
  );
}

interface BarsProps {
  plot: Plot;
  series: Series[];
  active: number | null;
  count: number;
}

function Bars({ plot, series, active, count }: BarsProps) {
  const width = clamp(plot.band - GAP, 1, MAX_BAR_WIDTH);
  return Array.from({ length: count }, (_, bucket) => {
    const parts = series
      .map(({ name, slot, values }) => ({ name, slot, value: values[bucket] ?? 0 }))
      .filter((part) => part.value > 0);
    let below = 0;
    return (
      <g key={bucket} opacity={active === null || active === bucket ? 1 : 0.5}>
        {parts.map(({ name, slot, value }, i) => {
          const isTop = i === parts.length - 1;
          const bottom = plot.y(below);
          below += value;
          // The gap between two segments comes out of the lower one, unless it is too thin.
          const height = bottom - plot.y(below);
          const gap = isTop || height <= 2 * GAP ? 0 : GAP;
          return (
            <path
              key={name}
              d={column(plot.x(bucket) - width / 2, bottom, width, height - gap, isTop ? 4 : 0)}
              fill={seriesColor(slot)}
            />
          );
        })}
      </g>
    );
  });
}

/** A column that stands on `bottom` with rounded top corners. */
function column(x: number, bottom: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, width / 2, height);
  return [
    `M${x},${bottom}`,
    `v${r - height}`,
    `q0,${-r} ${r},${-r}`,
    `h${width - 2 * r}`,
    `q${r},0 ${r},${r}`,
    `V${bottom}`,
    'Z',
  ].join('');
}

function Line({ plot, series, active }: { plot: Plot; series: Series; active: number | null }) {
  const { slot, values } = series;
  const isDrawn = (bucket: number) => values[bucket] != null;
  const points = values.flatMap((value, bucket) =>
    value === null ? [] : [{ bucket, x: plot.x(bucket), y: plot.y(value) }],
  );
  // A missing bucket interrupts the line instead of being drawn as if it had been measured.
  const path = points
    .map(({ bucket, x, y }) => `${isDrawn(bucket - 1) ? 'L' : 'M'}${x},${y}`)
    .join('');
  const hasMarker = (bucket: number) =>
    values.length <= MAX_POINTS_WITH_MARKERS ||
    bucket === active ||
    (!isDrawn(bucket - 1) && !isDrawn(bucket + 1));
  return (
    <g stroke={seriesColor(slot)} fill={seriesColor(slot)}>
      <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {points
        .filter(({ bucket }) => hasMarker(bucket))
        .map(({ bucket, x, y }) => (
          <circle
            key={bucket}
            cx={x}
            cy={y}
            r={bucket === active ? 5 : 4}
            stroke="var(--surface)"
            strokeWidth={2}
          />
        ))}
    </g>
  );
}
