import Link from 'next/link';
import { formatDuration } from '@/lib/format';
import type { WaterfallRow } from '@/lib/waterfall';
import { Status } from './status';

const TYPES = {
  llm: { label: 'LLM', color: 'var(--series-0)' },
  tool: { label: 'Tool', color: 'var(--series-1)' },
  retrieval: { label: 'Retrieval', color: 'var(--series-2)' },
  generic: { label: 'Step', color: 'var(--series-other)' },
} as const;

const MAX_INDENT_LEVELS = 12;

interface WaterfallProps {
  traceId: string;
  rows: WaterfallRow[];
  selected: string | undefined;
}

/** The span tree as a table. Selecting a span is a link, so the selection is part of the URL. */
export function Waterfall({ traceId, rows, selected }: WaterfallProps) {
  return (
    <div className="card overflow-x-auto" tabIndex={0} role="region" aria-labelledby="timeline">
      <table className="data-table min-w-md table-fixed">
        <colgroup>
          <col className="w-52" />
          <col className="w-24" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Span</th>
            <th scope="col" className="text-right">
              Duration
            </th>
            <td aria-hidden="true" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <SpanRow
              key={row.span.id}
              row={row}
              href={{ pathname: `/traces/${traceId}`, query: { span: row.span.id } }}
              isSelected={row.span.id === selected}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface SpanRowProps {
  row: WaterfallRow;
  href: { pathname: string; query: { span: string } };
  isSelected: boolean;
}

function SpanRow({ row: { span, depth, left, width }, href, isSelected }: SpanRowProps) {
  const { label, color } = TYPES[span.type];
  const isRunning = span.durationMs === null;
  return (
    <tr className={isSelected ? 'bg-hover' : 'hover:bg-hover'}>
      <th scope="row">
        <div style={{ paddingLeft: `${Math.min(depth, MAX_INDENT_LEVELS) * 0.875}rem` }}>
          <Link
            href={href}
            scroll={false}
            prefetch={false}
            aria-current={isSelected ? 'true' : undefined}
            title={span.name}
            className="block truncate underline-offset-2 hover:underline aria-[current]:underline"
          >
            <span className="sr-only">Level {depth + 1}: </span>
            {span.name}
          </Link>
          <span className="flex items-center gap-2 text-xs font-normal text-muted">
            <span className="size-2 rounded-full" style={{ background: color }} />
            {label}
            {span.status === 'error' && <Status isError />}
          </span>
        </div>
      </th>
      <td className="text-right whitespace-nowrap">
        {span.durationMs === null ? 'Running' : formatDuration(span.durationMs)}
      </td>
      <td aria-hidden="true">
        <div className="relative h-3 overflow-hidden rounded-sm bg-page">
          <div
            className="absolute h-3 min-w-0.5 rounded-sm"
            style={{
              left: `${Math.min(left, 99)}%`,
              width: `${width}%`,
              background: color,
              opacity: isRunning ? 0.5 : 1,
            }}
          />
        </div>
      </td>
    </tr>
  );
}
