import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Page } from '../src/common/pagination.js';
import { type TraceDetail, type TraceSummary } from '../src/traces/traces.schemas.js';
import { type ApiClient, Harness, type TestProject } from './harness.js';

let api: Harness;
let project: TestProject;

beforeAll(async () => {
  api = await Harness.start();
  await api.startWorker();
  project = await api.createProject();
});
afterAll(() => api.stop());

const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();
const trace = (id: string, minute: number, rest: object = {}) => ({
  id,
  name: id,
  startedAt: at(minute),
  ...rest,
});
const span = (traceId: string, id: string, rest: object = {}) => ({
  traceId,
  id,
  type: 'generic',
  name: id,
  startedAt: at(0),
  ...rest,
});

const list = async (client: ApiClient, query = ''): Promise<Page<TraceSummary>> => {
  const res = await client.get(`/v1/traces?${query}`).expect(200);
  return res.body as Page<TraceSummary>;
};
const listIds = async (client: ApiClient, query: string) =>
  (await list(client, query)).data.map((t) => t.id);

describe('trace list', () => {
  it('pages through ties and concurrent inserts without gaps or repeats', async () => {
    const { client } = await api.createProject();
    // Every trace has the same start time, so only the ID orders them.
    const ids = Array.from({ length: 7 }, (_, i) => `t${i}`);
    await api.ingest(client, { traces: ids.map((id) => trace(id, 0)) });

    const seen: string[] = [];
    let cursor = '';
    for (let page = 0; page < 4; page++) {
      const { data, nextCursor } = await list(client, `limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...data.map((t) => t.id));
      // Newer traces keep arriving while the client pages.
      await api.ingest(client, { traces: [trace(`new-${page}`, page + 1)] });
      cursor = nextCursor ?? '';
    }
    expect(cursor).toBe('');
    expect(seen).toEqual([...ids].reverse());
  });

  it('filters', async () => {
    const { client } = await api.createProject();
    await api.ingest(client, {
      traces: [
        trace('a', 1, { environment: 'prod', userId: 'u1', sessionId: 's1' }),
        trace('b', 2, { environment: 'prod', userId: 'u2', sessionId: 's1' }),
        trace('c', 3, { environment: 'dev', userId: 'u1' }),
      ],
      spans: [
        span('a', '1', { status: 'error' }),
        span('a', '2', { type: 'llm', model: 'm1' }),
        span('b', '1', { type: 'llm', model: 'm2' }),
      ],
    });
    expect(await listIds(client, '')).toEqual(['c', 'b', 'a']);
    expect(await listIds(client, 'environment=prod')).toEqual(['b', 'a']);
    expect(await listIds(client, 'userId=u1')).toEqual(['c', 'a']);
    expect(await listIds(client, 'sessionId=s1&userId=u2')).toEqual(['b']);
    expect(await listIds(client, 'status=error')).toEqual(['a']);
    expect(await listIds(client, 'status=ok')).toEqual(['c', 'b']);
    expect(await listIds(client, 'model=m2')).toEqual(['b']);
    // from is inclusive, to is exclusive.
    expect(await listIds(client, `from=${at(2)}&to=${at(3)}`)).toEqual(['b']);
  });

  it('rejects unknown parameters and foreign cursors', async () => {
    await project.client.get('/v1/traces?projectId=other').expect(400);
    const cursor = Buffer.from(JSON.stringify([at(0), "x' OR 1=1"])).toString('base64url');
    await project.client.get(`/v1/traces?cursor=${cursor}`).expect(400);
  });
});

describe('trace detail', () => {
  it('returns the span tree, totals and unknown costs', async () => {
    const model = `priced-${project.id}`;
    await api.admin.post('/v1/admin/model-prices', {
      model,
      inputUsdPerMillion: '1',
      outputUsdPerMillion: '2',
      effectiveFrom: '2026-01-01T00:00:00Z',
    });
    await api.ingest(project.client, {
      traces: [trace('detail', 0, { metadata: { release: 'r1' } })],
      spans: [
        span('detail', 'answer', {
          parentSpanId: 'root',
          type: 'llm',
          model,
          inputTokens: 100,
          outputTokens: 50,
          startedAt: at(1),
          endedAt: at(2),
          input: [{ role: 'user', content: 'hello' }],
        }),
        span('detail', 'root', { endedAt: at(3) }),
        span('detail', 'judge', {
          type: 'llm',
          model: 'no-price',
          inputTokens: 5,
          outputTokens: 5,
          startedAt: at(2),
          parentSpanId: 'not-delivered',
          status: 'error',
        }),
      ],
    });

    const res = await project.client.get('/v1/traces/detail').expect(200);
    const detail = res.body as TraceDetail;
    expect(detail).toMatchObject({
      id: 'detail',
      metadata: { release: 'r1' },
      spanCount: 3,
      errorCount: 1,
      inputTokens: 105,
      outputTokens: 55,
      costUsd: '0.0002',
      unpricedSpans: 1,
      spansTruncated: false,
      spans: [
        {
          id: 'root',
          children: [{ id: 'answer', costUsd: '0.0002', durationMs: 60_000, children: [] }],
        },
        { id: 'judge', parentSpanId: 'not-delivered', costUsd: null, durationMs: null },
      ],
    });
    expect(JSON.stringify(detail)).not.toContain('hello');

    const answer = await project.client.get('/v1/traces/detail/spans/answer').expect(200);
    expect(answer.body).toMatchObject({
      id: 'answer',
      input: [{ content: 'hello' }],
      output: null,
    });
  });

  it('truncates very large traces but keeps their totals', async () => {
    const { client } = await api.createProject();
    for (const part of [0, 1, 2]) {
      const spans = Array.from({ length: 334 }, (_, i) => span('big', `s${part}-${i}`));
      await client.post('/v1/ingest', { spans }).expect(202);
    }
    await api.drain();
    const res = await client.get('/v1/traces/big').expect(200);
    const detail = res.body as TraceDetail;
    expect(detail).toMatchObject({ spanCount: 1002, spansTruncated: true });
    expect(detail.spans).toHaveLength(1000);
  });
});

describe('tenant isolation', () => {
  it("never shows another project's traces, spans or metadata", async () => {
    const [owner, other] = [await api.createProject(), await api.createProject()];
    await api.ingest(owner.client, {
      traces: [trace('shared-id', 0, { userId: 'owner-user' })],
      spans: [span('shared-id', 'owner-span', { input: 'owner secret' })],
    });

    expect((await list(other.client)).data).toEqual([]);
    expect((await list(other.client, 'userId=owner-user')).data).toEqual([]);
    const missing = await other.client.get('/v1/traces/does-not-exist').expect(404);
    const foreign = await other.client.get('/v1/traces/shared-id').expect(404);
    const withoutId = (body: { error: object }) => ({ ...body.error, requestId: undefined });
    // The same answer for both, so IDs of other projects cannot be probed.
    expect(withoutId(foreign.body as never)).toEqual(withoutId(missing.body as never));
    await other.client.get('/v1/traces/shared-id/spans/owner-span').expect(404);

    // The other project can use the same IDs without touching or seeing the owner's data.
    await api.ingest(other.client, { spans: [span('shared-id', 'other-span')] });
    const theirs = await other.client.get('/v1/traces/shared-id').expect(200);
    expect(theirs.body).toMatchObject({ name: null, spanCount: 1, spans: [{ id: 'other-span' }] });
    const own = await owner.client.get('/v1/traces/shared-id').expect(200);
    expect(own.body).toMatchObject({ name: 'shared-id', spans: [{ id: 'owner-span' }] });
  });

  it('stops serving a key on the first request after it is revoked', async () => {
    const { id, apiKey, client } = await api.createProject();
    await client.get('/v1/traces').expect(200);
    await api.admin.delete(`/v1/admin/projects/${id}/api-keys/${apiKey.id}`).expect(204);
    await client.get('/v1/traces').expect(401);
  });
});
