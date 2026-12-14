import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ProjectId } from '../src/auth/principal.js';
import { IngestRepository } from '../src/ingest/ingest.repository.js';
import { ingestBatchSchema } from '../src/ingest/ingest.schemas.js';
import { Harness, type TestProject } from './harness.js';

const at = (second: number) => new Date(Date.UTC(2026, 5, 1, 12, 0, second)).toISOString();

const span = (traceId: string, id: string, rest: object = {}) => ({
  traceId,
  id,
  type: 'generic',
  name: id,
  startedAt: at(10),
  endedAt: at(11),
  ...rest,
});

const storedSpans = async (api: Harness, projectId: ProjectId, traceId: string) => {
  const { rows } = await api.db.query<{ id: string; name: string; version: number; cost: string }>(
    `SELECT id, name, version, trim_scale(cost_usd) AS cost
       FROM spans WHERE project_id = $1 AND trace_id = $2 ORDER BY id`,
    [projectId, traceId],
  );
  return rows;
};

const storedTrace = async (api: Harness, projectId: ProjectId, traceId: string) => {
  const { rows } = await api.db.query<{ name: string | null; version: number; startedAt: string }>(
    `SELECT name, version, started_at AS "startedAt"
       FROM traces WHERE project_id = $1 AND id = $2`,
    [projectId, traceId],
  );
  return rows[0];
};

describe('storing batches', () => {
  let api: Harness;
  let project: TestProject;

  beforeAll(async () => {
    // One attempt only: a deadlock or any other hidden retry would surface as a dead letter.
    api = await Harness.start({ INGEST_MAX_ATTEMPTS: '1' });
    project = await api.createProject();
    await Promise.all([api.startWorker(), api.startWorker()]);
  });
  afterAll(() => api.stop());

  it('stores a batch once when it is delivered many times at once', async () => {
    const traceId = randomUUID();
    const batch = {
      traces: [{ id: traceId, name: 'request', startedAt: at(0) }],
      spans: [span(traceId, 'a'), span(traceId, 'b', { parentSpanId: 'a' })],
    };
    await Promise.all(
      Array.from({ length: 20 }, () => project.client.post('/v1/ingest', batch).expect(202)),
    );
    await api.drain();

    expect(await storedSpans(api, project.id, traceId)).toHaveLength(2);
    expect(await storedTrace(api, project.id, traceId)).toMatchObject({ name: 'request' });
    expect((await api.queue.deadLetters(1)).total).toBe(0);
  });

  it('converges on the highest version when overlapping batches race', async () => {
    const traceIds = Array.from({ length: 5 }, () => randomUUID());
    const batches = Array.from({ length: 30 }, (_, i) => {
      const spans = traceIds.flatMap((traceId) =>
        Array.from({ length: 10 }, (_unused, n) =>
          span(traceId, `s${n}`, { version: i + 1, name: `v${i + 1}` }),
        ),
      );
      // Opposite orders would deadlock if rows were locked in delivery order.
      return { spans: i % 2 === 0 ? spans : spans.reverse() };
    });
    await Promise.all(batches.map((b) => project.client.post('/v1/ingest', b).expect(202)));
    await api.drain();

    expect((await api.queue.deadLetters(1)).total).toBe(0);
    for (const traceId of traceIds) {
      const spans = await storedSpans(api, project.id, traceId);
      expect(spans).toHaveLength(10);
      expect(new Set(spans.map((s) => s.name))).toEqual(new Set(['v30']));
    }
  });

  it('accepts spans before their trace and children before their parent', async () => {
    const traceId = randomUUID();
    const send = (batch: object) => api.ingest(project.client, batch);

    await send({ spans: [span(traceId, 'child', { parentSpanId: 'root', startedAt: at(8) })] });
    expect(await storedTrace(api, project.id, traceId)).toEqual({
      name: null,
      version: 0,
      startedAt: at(8),
    });

    await send({ spans: [span(traceId, 'root', { startedAt: at(5) })] });
    expect(await storedTrace(api, project.id, traceId)).toMatchObject({ startedAt: at(5) });

    await send({ traces: [{ id: traceId, name: 'late trace', startedAt: at(4) }] });
    await send({ spans: [span(traceId, 'later', { startedAt: at(1), endedAt: at(2) })] });
    expect(await storedTrace(api, project.id, traceId)).toEqual({
      name: 'late trace',
      version: 1,
      startedAt: at(4),
    });
    expect(await storedSpans(api, project.id, traceId)).toHaveLength(3);
  });

  it('ignores an older version that arrives late', async () => {
    const traceId = randomUUID();
    const send = (version: number, name: string) =>
      api.ingest(project.client, { spans: [span(traceId, 'a', { version, name })] });
    await send(2, 'finished');
    await send(1, 'started');
    await send(2, 'conflicting duplicate');
    expect(await storedSpans(api, project.id, traceId)).toMatchObject([
      { name: 'finished', version: 2 },
    ]);
  });

  it('calculates cost from the price in effect, and leaves an unknown cost null', async () => {
    const model = `model-${randomUUID()}`;
    const addPrice = (inputUsdPerMillion: string, effectiveFrom: string) =>
      api.admin
        .post('/v1/admin/model-prices', {
          model,
          inputUsdPerMillion,
          outputUsdPerMillion: '15',
          effectiveFrom,
        })
        .expect(201);
    await addPrice('3', '2026-01-01T00:00:00Z');
    await addPrice('0.1', '2026-06-01T12:00:30Z');

    const traceId = randomUUID();
    const llm = (id: string, rest: object) =>
      span(traceId, id, { type: 'llm', model, inputTokens: 1000, outputTokens: 7, ...rest });
    await api.ingest(project.client, {
      spans: [
        llm('1-old-price', {}),
        llm('2-new-price', { startedAt: at(30), endedAt: at(31) }),
        llm('3-unknown-model', { model: 'never-priced' }),
        llm('4-no-model', { model: undefined }),
        llm('5-no-output-count', { outputTokens: undefined }),
        llm('6-before-any-price', { startedAt: '2025-01-01T00:00:00Z' }),
        llm('7-free', { inputTokens: 0, outputTokens: 0 }),
      ],
    });

    const spans = await storedSpans(api, project.id, traceId);
    expect(spans.map((s) => s.cost)).toEqual(['0.003105', '0.000205', null, null, null, null, '0']);
  });

  it('keeps identical IDs in two projects apart', async () => {
    const other = await api.createProject();
    const traceId = randomUUID();
    const send = (target: TestProject, name: string, version: number) =>
      api.ingest(target.client, {
        traces: [{ id: traceId, name, version, startedAt: at(0) }],
        spans: [span(traceId, 'a', { name, version })],
      });
    await send(project, 'mine', 1);
    await send(other, 'theirs', 9);

    expect(await storedTrace(api, project.id, traceId)).toMatchObject({ name: 'mine' });
    expect(await storedSpans(api, project.id, traceId)).toMatchObject([{ name: 'mine' }]);
    expect(await storedSpans(api, other.id, traceId)).toMatchObject([{ name: 'theirs' }]);
  });

  it('rejects an invalid batch as a whole and points at the problem', async () => {
    const traceId = randomUUID();
    const res = await project.client
      .post('/v1/ingest', { spans: [span(traceId, 'ok'), span(traceId, 'bad id')] })
      .expect(400);
    expect(res.body).toMatchObject({
      error: { code: 'validation_failed', details: [{ path: 'spans.1.id' }] },
    });
    await api.drain();
    expect(await storedSpans(api, project.id, traceId)).toEqual([]);
  });

  it('rejects a revoked key', async () => {
    const other = await api.createProject();
    await api.admin
      .delete(`/v1/admin/projects/${other.id}/api-keys/${other.apiKey.id}`)
      .expect(204);
    await other.client.post('/v1/ingest', { spans: [span('t', 'a')] }).expect(401);
  });
});

describe('failures', () => {
  let api: Harness;
  let project: TestProject;

  beforeEach(async () => {
    api = await Harness.start({ INGEST_MAX_ATTEMPTS: '3', INGEST_MAX_BACKLOG: '2' });
    project = await api.createProject();
  });
  afterEach(() => api.stop());

  const listDeadLetters = async () => {
    const res = await api.admin.get('/v1/admin/dead-letters').expect(200);
    return res.body as { total: number; data: { batchId: string }[] };
  };

  it('applies backpressure, retries, dead-letters and recovers', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const batch = (traceId: string) => ({ spans: [span(traceId, 'a')] });

    // No worker is running yet, so the backlog fills up.
    await project.client.post('/v1/ingest', batch(first)).expect(202);
    const accepted = await project.client.post('/v1/ingest', batch(second)).expect(202);
    const refused = await project.client.post('/v1/ingest', batch(randomUUID())).expect(503);
    expect(refused.body).toMatchObject({ error: { code: 'ingest_unavailable' } });
    expect(refused.headers['retry-after']).toBe('5');

    // The first batch succeeds on its last attempt; the second one keeps failing.
    const worker = await api.startWorker();
    const repository = worker.get(IngestRepository);
    const save = repository.save.bind(repository);
    const attempts = new Map<string, number>();
    const spy = vi.spyOn(repository, 'save').mockImplementation(async (projectId, b) => {
      const traceId = b.spans[0]?.traceId ?? '';
      const attempt = (attempts.get(traceId) ?? 0) + 1;
      attempts.set(traceId, attempt);
      if (traceId === second || attempt < 3) throw new Error('Connection terminated');
      await save(projectId, b);
    });
    await api.drain();
    expect(Object.fromEntries(attempts)).toEqual({ [first]: 3, [second]: 3 });
    expect(await storedSpans(api, project.id, first)).toHaveLength(1);
    expect(await storedSpans(api, project.id, second)).toHaveLength(0);

    const { batchId } = accepted.body as { batchId: string };
    const listed = await listDeadLetters();
    expect(listed).toMatchObject({
      total: 1,
      data: [
        { batchId, projectId: project.id, spans: 1, attempts: 3, error: 'Connection terminated' },
      ],
    });
    // The operator sees what failed, not what the project sent.
    expect(JSON.stringify(listed)).not.toContain(second);

    spy.mockRestore();
    await api.admin.post(`/v1/admin/dead-letters/${batchId}/retry`).expect(202);
    await api.drain();
    expect(await storedSpans(api, project.id, second)).toHaveLength(1);
    expect((await listDeadLetters()).total).toBe(0);
    await api.admin.post(`/v1/admin/dead-letters/${batchId}/retry`).expect(404);
  });

  it('dead-letters a permanent failure on the first attempt, without leaking row data', async () => {
    await api.startWorker();
    // A project that does not exist violates a foreign key, which no retry can fix.
    const batchId = await api.queue.add({
      projectId: randomUUID() as ProjectId,
      requestId: 'test',
      batch: ingestBatchSchema.parse({ spans: [span('secret-trace', 'a')] }),
    });
    await api.drain();

    const listed = await listDeadLetters();
    expect(listed.data).toMatchObject([
      { batchId, attempts: 1, error: 'Postgres error 23503 (traces_project_id_fkey)' },
    ]);
    await api.admin.delete(`/v1/admin/dead-letters/${batchId}`).expect(204);
    expect((await listDeadLetters()).total).toBe(0);
  });

  it('finishes the running batch before shutting down', async () => {
    const worker = await api.startWorker();
    const repository = worker.get(IngestRepository);
    const save = repository.save.bind(repository);
    const started = new Promise<void>((resolve) => {
      vi.spyOn(repository, 'save').mockImplementation(async (projectId, b) => {
        resolve();
        await sleep(200);
        await save(projectId, b);
      });
    });

    const traceId = randomUUID();
    await project.client.post('/v1/ingest', { spans: [span(traceId, 'a')] }).expect(202);
    await started;
    await worker.close();
    expect(await storedSpans(api, project.id, traceId)).toHaveLength(1);
  });

  it('answers 503 when Redis is unreachable', async () => {
    const broken = await Harness.start({ REDIS_URL: 'redis://127.0.0.1:1' });
    try {
      const { client } = await broken.createProject();
      const res = await client.post('/v1/ingest', { spans: [span('t', 'a')] }).expect(503);
      expect(res.body).toMatchObject({ error: { code: 'ingest_unavailable' } });
      await broken.admin.get('/v1/admin/dead-letters').expect(503);
      // Queries only need Postgres.
      await client.get('/v1/traces').expect(200);
    } finally {
      await broken.stop();
    }
  });
});
