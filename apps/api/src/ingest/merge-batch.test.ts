import { describe, expect, it } from 'vitest';
import { ingestBatchSchema } from './ingest.schemas.js';
import { mergeBatch } from './merge-batch.js';

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const span = (id: string, traceId: string, second: number, rest: object = {}) => ({
  id,
  traceId,
  type: 'generic',
  name: id,
  startedAt: at(second),
  ...rest,
});
const merge = (batch: object) => mergeBatch(ingestBatchSchema.parse(batch));

describe('mergeBatch', () => {
  it('keeps the highest version, and the first occurrence of a tie', () => {
    const { spans } = merge({
      spans: [
        span('a', 't', 0, { version: 2, name: 'final' }),
        span('a', 't', 0, { version: 1, name: 'started' }),
        span('a', 't', 0, { version: 2, name: 'late duplicate' }),
      ],
    });
    expect(spans.map((s) => s.name)).toEqual(['final']);
  });

  it('treats the same span ID in two traces as two spans', () => {
    expect(merge({ spans: [span('a', 't1', 0), span('a', 't2', 0)] }).spans).toHaveLength(2);
  });

  it('adds one placeholder per unknown trace, starting at its earliest span', () => {
    const { traces } = merge({ spans: [span('a', 't', 5), span('b', 't', 2), span('c', 't', 9)] });
    expect(traces).toEqual([{ id: 't', version: 0, startedAt: at(2) }]);
  });

  it('prefers a real trace in the same batch over a placeholder', () => {
    const { traces } = merge({
      traces: [{ id: 't', name: 'real', startedAt: at(3) }],
      spans: [span('a', 't', 1)],
    });
    expect(traces).toMatchObject([{ id: 't', version: 1, name: 'real', startedAt: at(3) }]);
  });
});
