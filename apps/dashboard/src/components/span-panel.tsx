import type { SpanDetail } from '@llm-trace/contracts';
import type { ReactNode } from 'react';
import { getSpan } from '@/lib/api';
import { formatCost, formatDateTime, formatDuration, formatInteger } from '@/lib/format';
import { Payload } from './payload';
import { FailureState } from './states';
import { Status } from './status';

export async function SpanPanel({ traceId, spanId }: { traceId: string; spanId: string }) {
  const result = await getSpan(traceId, spanId);
  if (!result.ok) return <FailureState result={result} />;
  const span = result.data;
  return (
    <div className="card space-y-4 p-4">
      <h3 className="font-semibold break-words">{span.name}</h3>
      <dl className="grid grid-cols-2 gap-3">
        <Fact label="Status">
          <Status isError={span.status === 'error'} />
        </Fact>
        <Fact label="Duration">
          {span.durationMs === null ? 'Running' : formatDuration(span.durationMs)}
        </Fact>
        <Fact label="Started">{formatDateTime(span.startedAt)}</Fact>
        {span.type === 'llm' && <LlmFacts span={span} />}
      </dl>
      {span.statusMessage !== null && (
        <p className="break-words whitespace-pre-wrap text-danger">{span.statusMessage}</p>
      )}
      <Payload title="Input" value={span.input} />
      <Payload title="Output" value={span.output} />
      {span.metadata != null && <Payload title="Metadata" value={span.metadata} />}
    </div>
  );
}

function LlmFacts({ span }: { span: SpanDetail }) {
  const tokens = (count: number | null) => (count === null ? 'Unknown' : formatInteger(count));
  return (
    <>
      <Fact label="Model">{span.model ?? 'Unknown'}</Fact>
      <Fact label="Tokens">
        {tokens(span.inputTokens)} in, {tokens(span.outputTokens)} out
      </Fact>
      <Fact label="Cost">{formatCost(span.costUsd)}</Fact>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}
