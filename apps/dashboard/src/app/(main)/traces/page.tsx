import type { TraceSummary } from '@llm-trace/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Cost } from '@/components/cost';
import { EmptyState, FailureState } from '@/components/states';
import { Status } from '@/components/status';
import { FILTER_NAMES, TraceFilters, type TraceFilterValues } from '@/components/trace-filters';
import { listTraces } from '@/lib/api';
import { formatCount, formatDateTime, formatElapsed } from '@/lib/format';
import { readParams } from '@/lib/search-params';
import { isRange, rangeStart } from '@/lib/time-range';

export const metadata: Metadata = { title: 'Traces' };

const PAGE_SIZE = '25';

export default async function TracesPage({ searchParams }: PageProps<'/traces'>) {
  const params = await searchParams;
  const filters = readParams(params, FILTER_NAMES);
  const { cursor } = readParams(params, ['cursor']);
  const { range, ...query } = filters;

  const result = await listTraces({
    ...query,
    from: isRange(range) ? rangeStart(range) : undefined,
    cursor,
    limit: PAGE_SIZE,
  });
  return (
    <>
      <h1 className="text-xl font-semibold">Traces</h1>
      <TraceFilters values={filters} />
      {result.ok ? (
        <>
          <TraceList traces={result.data.data} isFiltered={Object.keys(filters).length > 0} />
          <nav aria-label="Pages" className="flex justify-between">
            {cursor === undefined ? <span /> : <PageLink filters={filters}>Newest</PageLink>}
            {result.data.nextCursor !== null && (
              <PageLink filters={filters} cursor={result.data.nextCursor}>
                Older
              </PageLink>
            )}
          </nav>
        </>
      ) : (
        <FailureState result={result} />
      )}
    </>
  );
}

function PageLink(props: { filters: TraceFilterValues; cursor?: string; children: string }) {
  const query = { ...props.filters, ...(props.cursor !== undefined && { cursor: props.cursor }) };
  return (
    <Link href={{ pathname: '/traces', query }} prefetch={false} className="button">
      {props.children}
    </Link>
  );
}

function TraceList({ traces, isFiltered }: { traces: TraceSummary[]; isFiltered: boolean }) {
  if (traces.length === 0) {
    return isFiltered ? (
      <EmptyState title="No traces match these filters">
        Try a longer time range or fewer filters.
      </EmptyState>
    ) : (
      <EmptyState title="No traces yet">
        Send one with the SDK or the ingest API, and it will appear here.
      </EmptyState>
    );
  }
  return (
    <div className="card overflow-x-auto" tabIndex={0} role="region" aria-label="Traces">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Trace</th>
            <th scope="col">Started</th>
            <th scope="col">Status</th>
            {['Duration', 'Spans', 'Tokens', 'Cost'].map((label) => (
              <th key={label} scope="col" className="text-right">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {traces.map((trace) => (
            <TraceRow key={trace.id} trace={trace} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TraceRow({ trace }: { trace: TraceSummary }) {
  const failed = trace.errorCount;
  return (
    <tr className="hover:bg-hover">
      <th scope="row" className="max-w-72">
        <Link
          href={`/traces/${trace.id}`}
          prefetch={false}
          className="block truncate text-accent underline-offset-2 hover:underline"
        >
          {trace.name ?? trace.id}
        </Link>
      </th>
      <td className="whitespace-nowrap">
        <time dateTime={trace.startedAt}>{formatDateTime(trace.startedAt)}</time>
      </td>
      <td>
        {failed === 0 ? (
          <Status isError={false} />
        ) : (
          <Status isError label={`${failed} ${failed === 1 ? 'error' : 'errors'}`} />
        )}
      </td>
      <td className="text-right whitespace-nowrap">{formatElapsed(trace)}</td>
      <td className="text-right">{trace.spanCount}</td>
      <td className="text-right">{formatCount(trace.inputTokens + trace.outputTokens)}</td>
      <td className="text-right whitespace-nowrap">
        <Cost costUsd={trace.costUsd} unpricedSpans={trace.unpricedSpans} />
      </td>
    </tr>
  );
}
