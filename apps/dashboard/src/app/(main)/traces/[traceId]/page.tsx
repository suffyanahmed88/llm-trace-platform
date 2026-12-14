import type { TraceDetail } from '@llm-trace/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { type ReactNode, Suspense } from 'react';
import { Cost } from '@/components/cost';
import { Payload } from '@/components/payload';
import { SpanPanel } from '@/components/span-panel';
import { EmptyState, FailureState, LoadingState } from '@/components/states';
import { Waterfall } from '@/components/waterfall';
import { getTrace } from '@/lib/api';
import { formatCount, formatDateTime, formatElapsed } from '@/lib/format';
import { readParams } from '@/lib/search-params';
import { layOutWaterfall } from '@/lib/waterfall';

export const metadata: Metadata = { title: 'Trace' };

export default async function TracePage({ params, searchParams }: PageProps<'/traces/[traceId]'>) {
  const { traceId } = await params;
  const { span: selected } = readParams(await searchParams, ['span']);
  const result = await getTrace(traceId);
  if (!result.ok && result.failure === 'not_found') notFound();

  return (
    <>
      <Link
        href="/traces"
        prefetch={false}
        className="text-accent underline-offset-2 hover:underline"
      >
        <span aria-hidden="true">← </span>All traces
      </Link>
      {result.ok ? (
        <TraceView trace={result.data} selected={selected} />
      ) : (
        <FailureState result={result} />
      )}
    </>
  );
}

function TraceView({ trace, selected }: { trace: TraceDetail; selected: string | undefined }) {
  const rows = layOutWaterfall(trace.spans);
  return (
    <>
      <header className="space-y-1">
        <h1 className="text-xl font-semibold break-words">{trace.name ?? 'Unnamed trace'}</h1>
        <p className="font-mono text-xs break-all text-muted">{trace.id}</p>
      </header>
      <Facts trace={trace} />
      {rows.length === 0 ? (
        <EmptyState title="No spans yet">This trace has not reported any spans.</EmptyState>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-5">
          <section className="min-w-0 space-y-2 lg:col-span-3">
            <h2 id="timeline" className="font-semibold">
              Timeline
            </h2>
            <Waterfall traceId={trace.id} rows={rows} selected={selected} />
            {trace.spansTruncated && (
              <p className="text-muted">
                Showing the first {formatCount(rows.length)} of {formatCount(trace.spanCount)}{' '}
                spans. The totals above include all of them.
              </p>
            )}
          </section>
          <section aria-labelledby="span" className="min-w-0 space-y-2 lg:col-span-2">
            <h2 id="span" className="font-semibold">
              Selected span
            </h2>
            {selected === undefined ? (
              <p className="card p-4 text-muted">
                Select a span in the timeline to see its input and output.
              </p>
            ) : (
              <Suspense key={selected} fallback={<LoadingState label="Loading span" />}>
                <SpanPanel traceId={trace.id} spanId={selected} />
              </Suspense>
            )}
          </section>
        </div>
      )}
      {trace.metadata != null && <Payload title="Trace metadata" value={trace.metadata} />}
    </>
  );
}

function Facts({ trace }: { trace: TraceDetail }) {
  const facts: [label: string, value: ReactNode][] = [
    ['Started', formatDateTime(trace.startedAt)],
    ['Duration', formatElapsed(trace)],
    ['Failed spans', `${trace.errorCount} of ${trace.spanCount}`],
    ['Tokens', `${formatCount(trace.inputTokens)} in, ${formatCount(trace.outputTokens)} out`],
    ['Cost', <Cost key="cost" costUsd={trace.costUsd} unpricedSpans={trace.unpricedSpans} />],
    ['Environment', trace.environment],
    ['User', trace.userId],
    ['Session', trace.sessionId],
  ];
  return (
    <dl className="card grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt className="text-muted">{label}</dt>
          <dd className="font-medium break-words">{value ?? 'Not set'}</dd>
        </div>
      ))}
    </dl>
  );
}
