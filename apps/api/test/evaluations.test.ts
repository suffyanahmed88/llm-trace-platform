import { setTimeout as sleep } from 'node:timers/promises';
import {
  type ComparedItem,
  type Comparison,
  type EvaluationResult,
  type EvaluationRun,
  type EvaluationRunDetail,
  type Page,
} from '@llm-trace/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EvaluationJob, EvaluationQueue } from '../src/evaluations/evaluation.queue.js';
import { ScoringRepository } from '../src/evaluations/scoring.repository.js';
import { type ApiClient, Harness, type TestProject } from './harness.js';
import { JudgeServer, scored } from './judge-server.js';

/** Creates the dataset "d" with the items a, b, c ... that expect "answer a" and so on. */
const publish = (client: ApiClient, ...keys: string[]) =>
  client
    .post('/v1/datasets/d/versions', {
      items: keys.map((key) => ({ key, input: `question ${key}`, expected: `answer ${key}` })),
    })
    .expect(201);

const TEN = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

const exact = { name: 'exact', type: 'exact_match' };
const judged = { name: 'quality', type: 'llm_judge', rubric: 'Is it right?' };

const definition = (overrides: object = {}) => ({
  datasetId: 'd',
  datasetVersion: 1,
  variant: { name: 'baseline' },
  scorers: [exact],
  ...overrides,
});

const path = (runId: string, action = '') => `/v1/evaluation-runs/${runId}${action}`;

const createRun = (client: ApiClient, runId: string, overrides?: object) =>
  client.put(path(runId), definition(overrides));

const submit = (client: ApiClient, runId: string, ...results: object[]) =>
  client.post(path(runId, '/results'), { results });

const right = (...keys: string[]) => keys.map((key) => ({ itemKey: key, output: `answer ${key}` }));

const getRun = async (client: ApiClient, runId: string) =>
  (await client.get(path(runId)).expect(200)).body as EvaluationRunDetail;

const listResults = async (client: ApiClient, runId: string, query = '') => {
  const res = await client.get(path(runId, `/results${query}`)).expect(200);
  return res.body as Page<EvaluationResult>;
};

/** Runs something while no job reaches the queue, as if Redis had lost them. */
async function withoutJobs(api: Harness, run: () => PromiseLike<unknown>): Promise<void> {
  const notify = vi.spyOn(api.app.get(EvaluationQueue), 'notify').mockResolvedValue();
  await run();
  notify.mockRestore();
}

describe('runs without a worker', () => {
  let api: Harness;
  let project: TestProject;
  let client: ApiClient;

  beforeAll(async () => {
    api = await Harness.start();
    project = await api.createProject();
    client = project.client;
    await publish(client, 'a', 'b', 'c');
  });
  afterAll(async () => {
    // Otherwise the workers of later tests would pick up what is left here.
    await api.db.query('DELETE FROM evaluation_runs WHERE project_id = $1', [project.id]);
    await api.stop();
  });

  it('creates a run once, however often the request is sent', async () => {
    const body = { variant: { name: 'short prompt', model: 'm', promptVersion: 'v2' } };
    const res = await Promise.all([1, 2, 3].map(() => createRun(client, 'once', body)));
    expect(res.map(({ status }) => status).sort()).toEqual([200, 200, 201]);
    expect(res[0]?.body).toMatchObject({
      id: 'once',
      state: 'running',
      ...body,
      items: { total: 3, succeeded: 0, failed: 0, missing: 3 },
      scorers: [{ name: 'exact', type: 'exact_match', version: 1, pending: 0, passRate: 0 }],
      definitions: [{ ...exact, version: 1 }],
      judge: null,
      finishedAt: null,
    });
    const other = await createRun(client, 'once').expect(409);
    expect(other.body).toMatchObject({ error: { code: 'run_exists' } });
  });

  it.each([
    ['an unknown dataset', { datasetId: 'nope' }, 404],
    ['an unknown version', { datasetVersion: 2 }, 404],
    ['no scorer', { scorers: [] }, 400],
    ['two scorers with one name', { scorers: [exact, exact] }, 400],
    ['an unusable pattern', { scorers: [{ name: 'r', type: 'regex', pattern: '(' }] }, 400],
    ['a judge without a budget', { scorers: [judged] }, 400],
    ['a budget without a judge', { judgeBudgetUsd: '1' }, 400],
  ])('rejects %s', async (_name, overrides, status) => {
    await createRun(client, 'rejected', overrides).expect(status);
    await client.get(path('rejected')).expect(404);
  });

  it('accepts each result once and reports the items without one', async () => {
    await createRun(client, 'partial').expect(201);
    const first = await submit(client, 'partial', ...right('a')).expect(202);
    expect(first.body).toEqual({ accepted: 1, duplicates: 0 });
    const error = { itemKey: 'b', error: 'The model timed out' };
    const again = await submit(client, 'partial', ...right('a'), error).expect(202);
    expect(again.body).toEqual({ accepted: 1, duplicates: 1 });

    expect(await getRun(client, 'partial')).toMatchObject({
      items: { total: 3, succeeded: 1, failed: 1, missing: 1 },
      scorers: [{ pending: 1, passed: 0 }],
    });
    expect((await listResults(client, 'partial')).data).toMatchObject([
      { itemKey: 'a', status: 'succeeded', output: 'answer a', scores: [{ state: 'pending' }] },
      { itemKey: 'b', status: 'failed', error: 'The model timed out', scores: [] },
      { itemKey: 'c', status: 'missing', input: 'question c', output: null, scores: [] },
    ]);
  });

  it('rejects a request as a whole if one result is wrong', async () => {
    await createRun(client, 'strict').expect(201);
    await submit(client, 'strict', ...right('a')).expect(202);
    const changed = { itemKey: 'a', output: 'something else' };
    const conflict = await submit(client, 'strict', ...right('b'), changed).expect(409);
    expect(conflict.body).toMatchObject({ error: { code: 'result_exists' } });
    const unknown = await submit(client, 'strict', ...right('b', 'x')).expect(400);
    expect(unknown.body).toMatchObject({
      error: { code: 'unknown_item', details: [{ path: 'results.1.itemKey' }] },
    });
    await submit(client, 'strict', { itemKey: 'b' }).expect(400);
    await submit(client, 'strict', { itemKey: 'b', output: 1, error: 'both' }).expect(400);
    await submit(client, 'strict', ...right('b', 'b')).expect(400);
    await submit(client, 'strict', { itemKey: 'b', output: 'x'.repeat(65 * 1024) }).expect(400);

    const { data } = await listResults(client, 'strict');
    expect(data.map(({ status }) => status)).toEqual(['succeeded', 'missing', 'missing']);
  });

  it('takes no results after the end of a run', async () => {
    await createRun(client, 'ended').expect(201);
    for (let n = 0; n < 2; n += 1) {
      const res = await client.post(path('ended', '/finish')).expect(200);
      expect(res.body).toMatchObject({ state: 'completed', items: { missing: 3 } });
    }
    const late = await submit(client, 'ended', ...right('a')).expect(409);
    expect(late.body).toMatchObject({ error: { code: 'run_not_open' } });
    await client.post(path('ended', '/cancel')).expect(409);
  });

  it('cancels pending scores and stays canceled', async () => {
    await createRun(client, 'canceled').expect(201);
    await submit(client, 'canceled', ...right('a', 'b')).expect(202);
    for (let n = 0; n < 2; n += 1) {
      const res = await client.post(path('canceled', '/cancel')).expect(200);
      expect(res.body).toMatchObject({ state: 'canceled', scorers: [{ pending: 0, skipped: 2 }] });
    }
    await submit(client, 'canceled', ...right('c')).expect(409);
    await client.post(path('canceled', '/finish')).expect(409);
    const { data } = await listResults(client, 'canceled');
    expect(data[0]?.scores).toMatchObject([{ state: 'skipped', code: 'canceled', value: null }]);
  });

  it('pages through runs and results', async () => {
    const runs = await client.get('/v1/evaluation-runs?limit=2').expect(200);
    const { data, nextCursor } = runs.body as Page<EvaluationRun>;
    const rest = await client.get(`/v1/evaluation-runs?limit=100&cursor=${nextCursor}`).expect(200);
    const ids = [...data, ...(rest.body as Page<EvaluationRun>).data].map(({ id }) => id);
    expect(new Set(ids)).toEqual(new Set(['once', 'partial', 'strict', 'ended', 'canceled']));
    expect(ids).toHaveLength(5);
    const none = await client.get('/v1/evaluation-runs?datasetId=other').expect(200);
    expect(none.body).toMatchObject({ data: [] });

    const first = await listResults(client, 'partial', '?limit=2');
    expect(first.data.map((row) => row.itemKey)).toEqual(['a', 'b']);
    const second = await listResults(client, 'partial', `?limit=2&cursor=${first.nextCursor}`);
    expect(second.data.map((row) => row.itemKey)).toEqual(['c']);
    expect(second.nextCursor).toBeNull();
    await client.get(path('partial', '/results?limit=51')).expect(400);
  });

  it('keeps the runs of projects apart', async () => {
    const stranger = (await api.createProject()).client;
    await stranger.get(path('partial')).expect(404);
    await stranger.get(path('partial', '/results')).expect(404);
    await submit(stranger, 'partial', ...right('c')).expect(404);
    await stranger.post(path('partial', '/finish')).expect(404);
    await stranger.post(path('partial', '/cancel')).expect(404);
    const list = await stranger.get('/v1/evaluation-runs').expect(200);
    expect(list.body).toMatchObject({ data: [] });

    // The dataset belongs to the other project as well.
    await createRun(stranger, 'partial').expect(404);
    await publish(stranger, 'a');
    await createRun(stranger, 'partial').expect(201);
    await submit(stranger, 'partial', { itemKey: 'a', output: 'mine' }).expect(202);
    expect((await listResults(client, 'partial')).data[0]).toMatchObject({ output: 'answer a' });
    expect(await getRun(client, 'partial')).toMatchObject({ state: 'running' });
    await stranger.post(path('partial', '/cancel')).expect(200);
  });

  it('limits the number of open runs', async () => {
    const other = (await api.createProject()).client;
    await publish(other, 'a');
    for (let n = 0; n < 20; n += 1) await createRun(other, `run-${n}`).expect(201);
    const res = await createRun(other, 'one-more').expect(409);
    expect(res.body).toMatchObject({ error: { code: 'too_many_open_runs' } });
    await other.post(path('run-0', '/finish')).expect(200);
    await createRun(other, 'one-more').expect(201);
  });
});

describe('scoring', () => {
  let api: Harness;
  let project: TestProject;
  let client: ApiClient;

  beforeAll(async () => {
    api = await Harness.start({ EVALUATION_SWEEP_INTERVAL_MS: '50' });
    await api.startWorker();
    project = await api.createProject();
    client = project.client;
    await publish(client, 'a', 'b', 'c', 'd');
  });
  afterAll(() => api.stop());

  it('scores results with every scorer and never hides what is missing', async () => {
    const scorers = [
      exact,
      { name: 'number', type: 'numeric', absoluteTolerance: 1 },
      { ...judged, passAt: 5 },
    ];
    await createRun(client, 'mixed', { scorers, judgeBudgetUsd: '0' }).expect(201);
    const results = [
      ...right('a'),
      { itemKey: 'b', output: 'wrong' },
      { itemKey: 'c', error: 'The model timed out' },
    ];
    await submit(client, 'mixed', ...results).expect(202);
    await client.post(path('mixed', '/finish')).expect(200);
    const run = await api.waitForScores(client, 'mixed');

    expect(run).toMatchObject({
      state: 'completed',
      items: { total: 4, succeeded: 2, failed: 1, missing: 1 },
      judge: { provider: 'fake', model: 'word-overlap', costUsd: '0', reservedUsd: '0' },
      scorers: [
        // One of four items, although only two have a score.
        { name: 'exact', passed: 1, failed: 1, errors: 0, passRate: 0.25 },
        // The expected output is not a number, so nobody knows if the output is right.
        { name: 'number', passed: 0, failed: 0, errors: 2, passRate: 0 },
        { name: 'quality', passed: 1, failed: 1, errors: 0 },
      ],
    });
    // The failed item is known to be bad. The others could all be good.
    expect(run.scorers[1]?.passRateRange.high).toBeGreaterThan(0.75);

    const { data } = await listResults(client, 'mixed');
    expect(data[1]?.scores).toMatchObject([
      { scorer: 'exact', state: 'scored', value: 0, passed: false },
      { scorer: 'number', state: 'error', value: null, passed: null },
      { scorer: 'quality', state: 'scored', value: 0, reason: /^Fake judge/ },
    ]);
  });

  it('lists only the items with a problem', async () => {
    await createRun(client, 'problems').expect(201);
    await submit(client, 'problems', ...right('a', 'c'), { itemKey: 'b', output: '?' });
    await api.waitForScores(client, 'problems');
    const { data } = await listResults(client, 'problems', '?only=problems');
    expect(data.map(({ itemKey, status }) => [itemKey, status])).toEqual([
      ['b', 'succeeded'],
      ['d', 'missing'],
    ]);
  });

  it('waits for a trace that arrives after the result', async () => {
    const scorers = [
      { name: 'fast', type: 'latency', maxMs: 1_500 },
      { name: 'cheap', type: 'cost', maxUsd: '1' },
      exact,
    ];
    await createRun(client, 'traced', { scorers }).expect(201);
    const ids = { traceId: 'late', spanCount: 2 };
    await submit(client, 'traced', { ...right('a')[0], ...ids }, ...right('b')).expect(202);

    const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
    const span = { traceId: 'late', type: 'tool', startedAt: at(0), endedAt: at(1) };
    const trace = { id: 'late', name: 'answer', startedAt: at(0), endedAt: at(2) };
    await api.ingest(client, { traces: [trace], spans: [{ ...span, id: 's1', name: 'one' }] });
    await expect
      .poll(() => getRun(client, 'traced'))
      .toMatchObject({ scorers: [{ pending: 1 }, { pending: 1 }, { passed: 2 }] });
    // One span of two is here, so latency and cost are still unknown.
    await sleep(150);
    expect(await getRun(client, 'traced')).toMatchObject({
      scorers: [{ pending: 1 }, {}, {}],
    });

    await api.ingest(client, { spans: [{ ...span, id: 's2', name: 'two' }] });
    await api.waitForScores(client, 'traced');
    const { data } = await listResults(client, 'traced');
    expect(data[0]?.scores).toMatchObject([
      { scorer: 'cheap', state: 'scored', passed: true },
      { scorer: 'exact', state: 'scored', passed: true },
      { scorer: 'fast', state: 'scored', passed: false },
    ]);
    expect(data[1]?.scores).toMatchObject([
      { scorer: 'cheap', state: 'error', code: 'trace_unavailable' },
      { scorer: 'exact', state: 'scored' },
      { scorer: 'fast', state: 'error', code: 'trace_unavailable' },
    ]);
  });

  it('stops waiting for a trace after a while', async () => {
    const scorers = [{ name: 'fast', type: 'latency', maxMs: 1_500 }];
    await createRun(client, 'lost-trace', { scorers }).expect(201);
    await submit(client, 'lost-trace', { ...right('a')[0], traceId: 'never-sent' }).expect(202);
    await api.db.query(
      `UPDATE evaluation_results SET created_at = now() - interval '3 minutes'
        WHERE project_id = $1 AND run_id = 'lost-trace'`,
      [project.id],
    );
    await api.waitForScores(client, 'lost-trace');
    const { data } = await listResults(client, 'lost-trace');
    expect(data[0]?.scores).toMatchObject([{ state: 'error', code: 'trace_unavailable' }]);
  });

  it('finds results whose queue job was lost', async () => {
    await createRun(client, 'no-job').expect(201);
    await withoutJobs(api, () => submit(client, 'no-job', ...right('a')).expect(202));
    expect(await api.waitForScores(client, 'no-job')).toMatchObject({ scorers: [{ passed: 1 }] });
  });

  it('gives up on a score that stops every worker', async () => {
    await createRun(client, 'poison').expect(201);
    await submit(client, 'poison', ...right('a')).expect(202);
    await api.waitForScores(client, 'poison');
    await api.db.query(
      `UPDATE evaluation_scores
          SET state = 'pending', value = NULL, passed = NULL, attempts = 3, due_at = now()
        WHERE project_id = $1 AND run_id = 'poison'`,
      [project.id],
    );
    expect(await api.waitForScores(client, 'poison')).toMatchObject({ scorers: [{ errors: 1 }] });
    const { data } = await listResults(client, 'poison');
    expect(data[0]?.scores).toMatchObject([{ state: 'error', code: 'worker_crashed' }]);
  });
});

describe('comparison', () => {
  let api: Harness;
  let project: TestProject;
  let client: ApiClient;
  const KEYS = [...TEN, 'k', 'l'];

  beforeAll(async () => {
    api = await Harness.start();
    await api.startWorker();
    project = await api.createProject();
    client = project.client;
    await publish(client, ...KEYS);
  });
  afterAll(() => api.stop());

  /** Scores one run. Every item that is not mentioned gets the right answer. */
  const run = async (
    runId: string,
    outputs: Record<string, 'right' | 'wrong' | 'fails' | 'missing'>,
    overrides?: object,
  ) => {
    await createRun(client, runId, overrides).expect(201);
    const results = KEYS.flatMap((itemKey): object[] => {
      const outcome = outputs[itemKey] ?? 'right';
      if (outcome === 'missing') return [];
      if (outcome === 'fails') return [{ itemKey, error: 'The model timed out' }];
      return [{ itemKey, output: outcome === 'right' ? `answer ${itemKey}` : 'wrong' }];
    });
    await submit(client, runId, ...results).expect(202);
    await client.post(path(runId, '/finish')).expect(200);
    await api.waitForScores(client, runId);
  };

  const compare = async (runId: string, baseline: string) => {
    const res = await client.get(path(runId, `/comparison?baseline=${baseline}`)).expect(200);
    return res.body as Comparison;
  };
  const items = async (runId: string, query: string) => {
    const res = await client.get(path(runId, `/comparison/items?${query}`)).expect(200);
    return res.body as Page<ComparedItem>;
  };

  it('pairs the items and shows those that cannot be compared', async () => {
    await run('before', { a: 'wrong', b: 'wrong', c: 'wrong', d: 'missing', e: 'fails' });
    await run('after', { b: 'wrong', c: 'fails', e: 'right', f: 'wrong', g: 'missing' });
    const { run: now, baseline, scorers } = await compare('after', 'before');

    expect(now).toMatchObject({ id: 'after', items: { total: 12, failed: 1, missing: 1 } });
    expect(baseline).toMatchObject({ id: 'before', items: { failed: 1, missing: 1 } });
    // Better: a, e. Worse: f. Not comparable: d and g. The variant failing is a wrong answer.
    expect(scorers).toMatchObject([
      {
        scorer: 'exact',
        problem: null,
        improved: 2,
        regressed: 1,
        unchanged: 7,
        notComparable: 2,
        baselinePassed: 6,
        passed: 7,
        pValue: 1,
        verdict: 'no_clear_difference',
      },
    ]);
    expect(scorers[0]?.difference?.passRate).toBeCloseTo(0.1);
    expect(scorers[0]?.difference?.low).toBeLessThan(0);

    const all = await items('after', 'baseline=before&scorer=exact');
    expect(all.data.map(({ itemKey, change }) => `${itemKey} ${change}`)).toEqual([
      'a improved',
      'b unchanged',
      'c unchanged',
      'd not_comparable',
      'e improved',
      'f regressed',
      'g not_comparable',
      ...['h', 'i', 'j', 'k', 'l'].map((key) => `${key} unchanged`),
    ]);
    const { data } = await items('after', 'baseline=before&scorer=exact&change=improved&limit=1');
    expect(data).toMatchObject([
      {
        itemKey: 'a',
        input: 'question a',
        run: { status: 'succeeded', output: 'answer a', score: { passed: true } },
        baseline: { status: 'succeeded', output: 'wrong', score: { passed: false } },
      },
    ]);
    const missing = 'baseline=before&scorer=exact&change=not_comparable';
    expect((await items('after', missing)).data).toMatchObject([
      { itemKey: 'd', baseline: { status: 'missing', output: null, score: null } },
      { itemKey: 'g', run: { status: 'missing', output: null, score: null } },
    ]);
  });

  it('calls a difference real only if enough items changed', async () => {
    const wrong = (...keys: string[]) =>
      Object.fromEntries(keys.map((key) => [key, 'wrong' as const]));
    await run('five-wrong', wrong('a', 'b', 'c', 'd', 'e'));
    await run('six-wrong', wrong('a', 'b', 'c', 'd', 'e', 'f'));
    await run('all-right', {});
    const verdict = async (runId: string, baseline: string) =>
      (await compare(runId, baseline)).scorers[0]?.verdict;
    expect(await verdict('five-wrong', 'all-right')).toBe('no_clear_difference');
    expect(await verdict('six-wrong', 'all-right')).toBe('regressed');
    expect(await verdict('all-right', 'six-wrong')).toBe('improved');

    // The same six items with three scorers: each alone would be significant, together they are not.
    const scorers = ['one', 'two', 'three'].map((name) => ({ ...exact, name }));
    const others = scorers.map((scorer, n) => (n === 0 ? scorer : { ...scorer, type: 'contains' }));
    await run('three-before', {}, { scorers: others });
    await run('three-after', wrong('a', 'b', 'c', 'd', 'e', 'f'), { scorers: others });
    const three = await compare('three-after', 'three-before');
    expect(three.scorers.map((scorer) => [scorer.regressed, scorer.verdict])).toEqual(
      Array.from({ length: 3 }, () => [6, 'no_clear_difference']),
    );
  });

  it('does not compare scores that were made in different ways', async () => {
    const own = { ...exact, name: 'own' };
    const judge = { judgeBudgetUsd: '0' };
    const before = [{ ...exact, ignoreCase: true }, own, judged];
    await run('judged-before', {}, { scorers: before, ...judge });
    await run('judged-after', {}, { scorers: [exact, judged, { ...own, name: 'new' }], ...judge });
    await api.db.query(
      `UPDATE evaluation_runs SET judge_model = 'another' WHERE project_id = $1 AND id = $2`,
      [project.id, 'judged-before'],
    );
    const { scorers } = await compare('judged-after', 'judged-before');
    expect(scorers.map(({ scorer, problem }) => [scorer, problem])).toEqual([
      ['exact', 'different_definition'],
      ['quality', 'different_judge'],
      ['new', 'only_in_run'],
      ['own', 'only_in_baseline'],
    ]);
    for (const scorer of scorers) {
      expect(scorer).toMatchObject({
        verdict: 'not_comparable',
        notComparable: 12,
        unchanged: 0,
        difference: null,
        pValue: null,
      });
    }
    const { data } = await items('judged-after', 'baseline=judged-before&scorer=exact');
    expect(new Set(data.map(({ change }) => change))).toEqual(new Set(['not_comparable']));
  });

  it('rejects runs on different dataset versions and of other projects', async () => {
    await publish(client, 'a', 'b');
    await createRun(client, 'other-version', { datasetVersion: 2 }).expect(201);
    const res = await client
      .get(path('all-right', '/comparison?baseline=other-version'))
      .expect(409);
    expect(res.body).toMatchObject({ error: { code: 'different_dataset_version' } });
    await client.get(path('all-right', '/comparison')).expect(400);
    await client.get(path('all-right', '/comparison?baseline=nope')).expect(404);
    const unknown = '/comparison/items?baseline=six-wrong&scorer=nope';
    await client.get(path('all-right', unknown)).expect(400);

    const stranger = (await api.createProject()).client;
    await publish(stranger, ...KEYS);
    await createRun(stranger, 'all-right').expect(201);
    // Neither as the run nor as the baseline.
    await stranger.get(path('six-wrong', '/comparison?baseline=all-right')).expect(404);
    await stranger.get(path('all-right', '/comparison?baseline=six-wrong')).expect(404);
    const listed = '/comparison/items?baseline=six-wrong&scorer=exact';
    await stranger.get(path('all-right', listed)).expect(404);

    // The same IDs in both projects must not mix: here the run has no results yet.
    await createRun(stranger, 'six-wrong').expect(201);
    const own = await stranger.get(path('all-right', '/comparison?baseline=six-wrong')).expect(200);
    expect((own.body as Comparison).scorers).toMatchObject([
      { improved: 0, regressed: 0, unchanged: 0, notComparable: 12, verdict: 'not_comparable' },
    ]);
  });
});

describe('judge of a provider', () => {
  let server: JudgeServer;
  let scoring: ScoringRepository;
  let api: Harness;
  let project: TestProject;
  let client: ApiClient;
  const model = `judge-${crypto.randomUUID()}`;

  beforeAll(async () => {
    server = await JudgeServer.start();
    api = await Harness.start({
      JUDGE_PROVIDER: 'openai',
      JUDGE_MODEL: model,
      JUDGE_API_KEY: 'test-only-key',
      JUDGE_BASE_URL: server.url,
      JUDGE_TIMEOUT_MS: '300',
      JUDGE_MAX_OUTPUT_TOKENS: '100',
      EVALUATION_CONCURRENCY: '10',
    });
    // Two workers, as in a deployment with more than one.
    const [worker] = await Promise.all([api.startWorker(), api.startWorker()]);
    scoring = worker.get(ScoringRepository);
    project = await api.createProject();
    client = project.client;
    await publish(client, ...TEN);
  });
  beforeEach(() => {
    server.calls.length = 0;
    server.reply = () => scored(5);
  });
  afterEach(() => api.db.query('DELETE FROM evaluation_runs WHERE project_id = $1', [project.id]));
  afterAll(async () => {
    await api.stop();
    await server.stop();
  });

  const createJudged = (runId: string, judgeBudgetUsd = '100') =>
    createRun(client, runId, { scorers: [judged], judgeBudgetUsd });

  /** Takes the judge scores of a run as a worker does, and then does nothing with them. */
  const claimAsDeadWorker = async (job: EvaluationJob) => {
    const run = await scoring.findRun(job);
    if (run === undefined) throw new Error('The run is missing');
    const options = { isJudge: true, limit: 5, leaseMs: 60_000, traceScorers: [] };
    return { run, claimed: await scoring.claim(run, options) };
  };

  it('needs a price, because a budget means nothing without one', async () => {
    const res = await createJudged('unpriced').expect(409);
    expect(res.body).toMatchObject({ error: { code: 'judge_price_missing' } });
    await api.admin
      .post('/v1/admin/model-prices', {
        model,
        inputUsdPerMillion: '1000',
        outputUsdPerMillion: '10000',
        effectiveFrom: '2026-01-01T00:00:00Z',
      })
      .expect(201);
    const created = await createJudged('unpriced').expect(201);
    expect(created.body).toMatchObject({ judge: { provider: 'openai', model, budgetUsd: '100' } });
  });

  it('asks once for each result, with duplicate jobs and several workers', async () => {
    server.reply = () => ({ ...scored(4), delayMs: 20 });
    await createJudged('many-jobs').expect(201);
    const queue = api.app.get(EvaluationQueue);
    const job = { projectId: project.id, runId: 'many-jobs' };
    await submit(client, 'many-jobs', ...right(...TEN)).expect(202);
    await Promise.all(Array.from({ length: 30 }, () => queue.notify(job)));
    await submit(client, 'many-jobs', ...right(...TEN)).expect(202);

    const run = await api.waitForScores(client, 'many-jobs');
    // 100 input tokens for $0.10 and 20 output tokens for $0.20.
    expect(run).toMatchObject({
      scorers: [{ passed: 10 }],
      judge: { costUsd: '3', reservedUsd: '0' },
    });
    expect(server.calls).toHaveLength(10);
    const { data } = await listResults(client, 'many-jobs');
    expect(data[0]?.scores).toMatchObject([{ value: 0.75, judgeCostUsd: '0.3' }]);
  });

  it('scores and charges only the project of the job, even if run IDs are the same', async () => {
    const stranger = await api.createProject();
    await publish(stranger.client, 'a');
    const own = { scorers: [exact, judged], judgeBudgetUsd: '100' };
    for (const { client: owner } of [project, stranger]) {
      await createRun(owner, 'shared', own).expect(201);
    }
    await withoutJobs(api, async () => {
      await submit(client, 'shared', ...right('a')).expect(202);
      await submit(stranger.client, 'shared', { itemKey: 'a', output: 'secret' }).expect(202);
    });
    const before = await getRun(stranger.client, 'shared');

    const job = { projectId: project.id, runId: 'shared' };
    const { run, claimed } = await claimAsDeadWorker(job);
    await scoring.postpone(run, claimed, 0);
    const attempts = await api.db.query(
      'SELECT attempts FROM evaluation_scores WHERE project_id = $1',
      [stranger.id],
    );
    expect(attempts.rows).toEqual([{ attempts: 0 }, { attempts: 0 }]);

    const queue = api.app.get(EvaluationQueue);
    await queue.notify(job);
    expect(await api.waitForScores(client, 'shared')).toMatchObject({
      scorers: [{ passed: 1 }, { passed: 1 }],
      judge: { costUsd: '0.3', reservedUsd: '0' },
    });
    expect(await getRun(stranger.client, 'shared')).toEqual(before);
    expect(before.scorers).toMatchObject([{ pending: 1 }, { pending: 1 }]);
    expect(server.calls).toHaveLength(1);
    expect(JSON.stringify(server.calls)).not.toContain('secret');

    server.reply = () => scored(1);
    await queue.notify({ projectId: stranger.id, runId: 'shared' });
    expect(await api.waitForScores(stranger.client, 'shared')).toMatchObject({
      scorers: [{ failed: 1 }, { failed: 1 }],
      judge: { costUsd: '0.3' },
    });
    expect(await getRun(client, 'shared')).toMatchObject({
      scorers: [{ passed: 1 }, { passed: 1 }],
      judge: { costUsd: '0.3' },
    });
    for (const owner of [client, stranger.client]) {
      const { data } = await listResults(owner, 'shared');
      expect(data[0]?.scores[1]).toMatchObject({ scorer: 'quality', judgeCostUsd: '0.3' });
    }
  });

  it('resumes after a crash without asking again about finished results', async () => {
    await createJudged('crashed').expect(201);
    await submit(client, 'crashed', ...right('a', 'b')).expect(202);
    await api.waitForScores(client, 'crashed');
    expect(server.calls).toHaveLength(2);

    // A worker takes the next two scores and dies.
    await withoutJobs(api, () => submit(client, 'crashed', ...right('c', 'd')).expect(202));
    const job = { projectId: project.id, runId: 'crashed' };
    expect((await claimAsDeadWorker(job)).claimed).toHaveLength(2);

    // While the claim is valid, the others leave them alone. There could be a slow call running.
    const queue = api.app.get(EvaluationQueue);
    await queue.notify(job);
    await sleep(200);
    expect(server.calls).toHaveLength(2);

    await api.db.query(
      `UPDATE evaluation_scores SET due_at = now()
        WHERE project_id = $1 AND run_id = 'crashed' AND state = 'pending'`,
      [project.id],
    );
    await queue.notify(job);
    expect(await api.waitForScores(client, 'crashed')).toMatchObject({ scorers: [{ passed: 4 }] });
    expect(server.calls).toHaveLength(4);
  });

  it('never spends more than the budget', async () => {
    // A call can cost about $3 at most and really costs $0.30.
    await createJudged('small-budget', '4').expect(201);
    await submit(client, 'small-budget', ...right(...TEN)).expect(202);
    const run = await api.waitForScores(client, 'small-budget');
    const [summary] = run.scorers;
    expect(summary?.passed).toBe(server.calls.length);
    expect(summary?.passed).toBeGreaterThan(0);
    expect(summary?.skipped).toBe(10 - server.calls.length);
    expect(summary?.skipped).toBeGreaterThan(0);
    expect(Number(run.judge?.costUsd)).toBeCloseTo(0.3 * server.calls.length);
    const { data } = await listResults(client, 'small-budget', '?only=problems');
    expect(data[0]?.scores).toMatchObject([{ state: 'skipped', code: 'budget_exhausted' }]);
  });

  it('records a failing judge as an error and keeps unanswered calls in the budget', async () => {
    server.reply = () => ({ isSilent: true });
    await createJudged('silent').expect(201);
    await submit(client, 'silent', ...right('a')).expect(202);
    const run = await api.waitForScores(client, 'silent');
    expect(run.scorers).toMatchObject([{ errors: 1, failed: 0 }]);
    expect(run.judge?.costUsd).toBe('0');
    expect(Number(run.judge?.reservedUsd)).toBeGreaterThan(0);
    expect(server.calls).toHaveLength(3);
  });

  it('stops asking after a cancellation but counts the calls that were running', async () => {
    server.reply = () => ({ ...scored(5), delayMs: 250 });
    await createJudged('stopped').expect(201);
    await submit(client, 'stopped', ...right(...TEN)).expect(202);
    await expect.poll(() => server.calls.length).toBeGreaterThan(0);
    await client.post(path('stopped', '/cancel')).expect(200);
    const asked = server.calls.length;
    await sleep(400);
    expect(server.calls).toHaveLength(asked);
    const run = await getRun(client, 'stopped');
    expect(run).toMatchObject({ state: 'canceled', scorers: [{ passed: 0, skipped: 10 }] });
    expect(Number(run.judge?.costUsd)).toBeCloseTo(0.3 * asked);
  });
});
