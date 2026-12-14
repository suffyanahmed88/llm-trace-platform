import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LlmMetrics } from '../src/metrics/metrics.schemas.js';
import { type ApiClient, Harness } from './harness.js';

let api: Harness;
const model = `model-${randomUUID()}`;

beforeAll(async () => {
  api = await Harness.start();
  await api.startWorker();
  await api.admin
    .post('/v1/admin/model-prices', {
      model,
      inputUsdPerMillion: '1',
      outputUsdPerMillion: '1',
      effectiveFrom: '2026-01-01T00:00:00Z',
    })
    .expect(201);
});
afterAll(() => api.stop());

const start = Date.UTC(2026, 5, 1, 10);
const at = (minute: number, ms = 0) => new Date(start + minute * 60_000 + ms).toISOString();

let nextId = 0;
const call = (minute: number, durationMs: number | null, rest: object = {}) => ({
  traceId: 't',
  id: `call-${nextId++}`,
  type: 'llm',
  name: 'completion',
  model,
  inputTokens: 10,
  outputTokens: 10,
  startedAt: at(minute),
  endedAt: durationMs === null ? undefined : at(minute, durationMs),
  ...rest,
});

const metrics = async (client: ApiClient, query: string): Promise<LlmMetrics> => {
  const res = await client.get(`/v1/metrics/llm?${query}`).expect(200);
  return res.body as LlmMetrics;
};

it('aggregates by model and bucket, with totals over the whole range', async () => {
  const { client } = await api.createProject();
  await api.ingest(client, {
    spans: [
      call(0, 100),
      call(1, 200),
      call(2, 300, { status: 'error' }),
      call(60, 1000),
      call(61, null),
      call(5, 50, { model: 'unpriced' }),
      call(120, 9999), // At the end of the range, which is exclusive.
      {
        ...call(3, 1),
        type: 'tool',
        model: undefined,
        inputTokens: undefined,
        outputTokens: undefined,
      },
    ],
  });

  const result = await metrics(client, `from=${at(0)}&to=${at(120)}&bucket=hour`);
  const unpriced = {
    model: 'unpriced',
    calls: 1,
    errors: 0,
    errorRate: 0,
    inputTokens: 10,
    outputTokens: 10,
    costUsd: null,
    unpricedSpans: 1,
    latencyMs: { p50: 50, p95: 50 },
  };
  const priced = { model, unpricedSpans: 0 };
  expect(result.series).toEqual([
    {
      ...priced,
      bucketStart: at(0),
      calls: 3,
      errors: 1,
      errorRate: 1 / 3,
      inputTokens: 30,
      outputTokens: 30,
      costUsd: '0.00006',
      latencyMs: { p50: 200, p95: 290 },
    },
    { ...unpriced, bucketStart: at(0) },
    {
      ...priced,
      bucketStart: at(60),
      calls: 2,
      errors: 0,
      errorRate: 0,
      inputTokens: 20,
      outputTokens: 20,
      costUsd: '0.00004',
      latencyMs: { p50: 1000, p95: 1000 },
    },
  ]);
  expect(result.totals).toEqual([
    {
      ...priced,
      calls: 5,
      errors: 1,
      errorRate: 0.2,
      inputTokens: 50,
      outputTokens: 50,
      costUsd: '0.0001',
      latencyMs: { p50: 250, p95: expect.closeTo(895, 6) as number },
    },
    unpriced,
  ]);

  const filtered = await metrics(client, `from=${at(0)}&to=${at(120)}&model=unpriced`);
  expect(filtered.totals).toEqual([unpriced]);
});

it("does not count another project's calls", async () => {
  const [owner, other] = [await api.createProject(), await api.createProject()];
  await api.ingest(owner.client, { spans: [call(0, 100)] });
  const range = `from=${at(0)}&to=${at(60)}`;
  expect((await metrics(owner.client, range)).totals).toHaveLength(1);
  expect(await metrics(other.client, range)).toEqual({ totals: [], series: [] });
});

it('bounds the range', async () => {
  const { client } = await api.createProject();
  const get = (query: string) => client.get(`/v1/metrics/llm?${query}`);
  await get(`from=${at(0)}`).expect(400);
  await get(`from=${at(60)}&to=${at(0)}`).expect(400);
  await get(`from=${at(0)}&to=${at(1001)}&bucket=minute`).expect(400);
  await get(`from=${at(0)}&to=${at(1000)}&bucket=minute`).expect(200);
});
