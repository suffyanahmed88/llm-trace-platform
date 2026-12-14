import {
  type Dataset,
  type DatasetItem,
  type DatasetVersion,
  type Page,
} from '@llm-trace/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiClient, Harness, type TestProject } from './harness.js';

let api: Harness;
let project: TestProject;

beforeAll(async () => {
  api = await Harness.start();
  await api.startWorker();
  project = await api.createProject();
});
afterAll(() => api.stop());

const items = (...keys: string[]) =>
  keys.map((key) => ({ key, input: { question: key }, expected: `answer ${key}` }));

const publish = (client: ApiClient, id: string, body: object) =>
  client.post(`/v1/datasets/${id}/versions`, body);

const listItems = async (client: ApiClient, path: string): Promise<DatasetItem[]> => {
  const res = await client.get(`/v1/datasets/${path}/items`).expect(200);
  return (res.body as Page<DatasetItem>).data;
};

describe('versions', () => {
  it('keeps every version as it was published', async () => {
    const { client } = project;
    const first = await publish(client, 'kept', { items: items('a', 'b') }).expect(201);
    expect(first.body).toMatchObject({ datasetId: 'kept', version: 1, itemCount: 2 });
    await publish(client, 'kept', { items: items('b', 'c', 'd'), description: 'more' }).expect(201);

    expect((await listItems(client, 'kept/versions/1')).map((i) => i.key)).toEqual(['a', 'b']);
    expect(await listItems(client, 'kept/versions/2')).toMatchObject([
      { key: 'b', input: { question: 'b' }, expected: 'answer b', metadata: null, source: null },
      { key: 'c' },
      { key: 'd' },
    ]);
    const dataset = await client.get('/v1/datasets/kept').expect(200);
    expect(dataset.body).toMatchObject({ latestVersion: 2, itemCount: 3 });

    for (const table of ['dataset_versions', 'dataset_items']) {
      await expect(
        api.db.query(`UPDATE ${table} SET version = 9 WHERE project_id = $1`, [project.id]),
      ).rejects.toThrow('immutable');
    }
  });

  it('does not create a version for unchanged content', async () => {
    const { client } = project;
    await publish(client, 'same', { items: [{ key: 'a', input: { x: 1, y: 2 } }] }).expect(201);
    const again = await publish(client, 'same', {
      items: [{ key: 'a', input: { y: 2, x: 1 }, expected: null }],
    }).expect(200);
    expect((again.body as DatasetVersion).version).toBe(1);
    await publish(client, 'same', { items: [{ key: 'a', input: { x: 1, y: 3 } }] }).expect(201);
  });

  it('gives concurrent publications different numbers', async () => {
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    const responses = await Promise.all(
      keys.map((key) => publish(project.client, 'race', { items: items(key) })),
    );
    const versions = responses.map((res) => (res.body as DatasetVersion).version);
    expect(versions.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('pages through items and versions', async () => {
    const { client } = project;
    await publish(client, 'paged', { items: items('z', 'a', 'm') }).expect(201);
    await publish(client, 'paged', { items: items('z') }).expect(201);

    const path = '/v1/datasets/paged/versions';
    const first = await client.get(`${path}/1/items?limit=2`).expect(200);
    const { data, nextCursor } = first.body as Page<DatasetItem>;
    expect(data.map((item) => item.key)).toEqual(['z', 'a']);
    const second = await client.get(`${path}/1/items?limit=2&cursor=${nextCursor}`).expect(200);
    expect(second.body).toMatchObject({ data: [{ key: 'm' }], nextCursor: null });

    const newest = await client.get(`${path}?limit=1`).expect(200);
    expect(newest.body).toMatchObject({ data: [{ version: 2 }], nextCursor: '2' });
    const oldest = await client.get(`${path}?limit=1&cursor=2`).expect(200);
    expect(oldest.body).toMatchObject({ data: [{ version: 1 }], nextCursor: null });
  });

  it.each([
    ['no items', { items: [] }, 'items'],
    ['a duplicate key', { items: items('a', 'a') }, 'items.1.key'],
    ['an item without input', { items: [{ key: 'a' }] }, 'items.0.input'],
    ['an item above 64 KiB', { items: [{ key: 'a', input: 'x'.repeat(65_536) }] }, 'items.0'],
    [
      'too many items',
      { items: items(...Array.from({ length: 1001 }, (_, i) => `k${i}`)) },
      'items',
    ],
  ])('rejects %s', async (_name, body, path) => {
    const res = await publish(project.client, 'invalid', body).expect(400);
    const { error } = res.body as { error: { details: { path: string }[] } };
    expect(error.details[0]?.path).toBe(path);
  });
});

describe('items from spans', () => {
  beforeAll(async () => {
    const startedAt = '2026-06-01T12:00:00Z';
    const span = { traceId: 't', type: 'generic', startedAt };
    await api.ingest(project.client, {
      spans: [
        { ...span, id: 'good', name: 'answer', input: { q: 1 }, output: 'recorded' },
        { ...span, id: 'empty', name: 'no payloads' },
      ],
    });
    await publish(project.client, 'spans', { items: items('a') }).expect(201);
  });
  const add = (client: ApiClient, body: object, dataset = 'spans') =>
    client.post(`/v1/datasets/${dataset}/items/from-span`, body);

  it('publishes a version with one more item', async () => {
    const res = await add(project.client, { traceId: 't', spanId: 'good' }).expect(201);
    expect(res.body).toMatchObject({ version: 2, itemCount: 2 });
    expect(await listItems(project.client, 'spans/versions/2')).toMatchObject([
      { key: 'a', source: null },
      {
        key: 'good',
        input: { q: 1 },
        expected: 'recorded',
        source: { traceId: 't', spanId: 'good' },
      },
    ]);
    expect(await listItems(project.client, 'spans/versions/1')).toHaveLength(1);

    const corrected = { traceId: 't', spanId: 'good', key: 'corrected', expected: 'better' };
    await add(project.client, corrected).expect(201);
    expect((await listItems(project.client, 'spans/versions/3'))[2]).toMatchObject({
      key: 'corrected',
      expected: 'better',
    });
  });

  it('explains why a span cannot become an item', async () => {
    const { client } = project;
    const duplicate = await add(client, { traceId: 't', spanId: 'good', key: 'a' }).expect(409);
    expect(duplicate.body).toMatchObject({ error: { code: 'item_exists' } });
    const empty = await add(client, { traceId: 't', spanId: 'empty' }).expect(409);
    expect(empty.body).toMatchObject({ error: { code: 'span_without_input' } });
    await add(client, { traceId: 't', spanId: 'missing' }).expect(404);
    await add(client, { traceId: 't', spanId: 'good' }, 'missing').expect(404);
  });

  it("does not reach another project's spans or datasets", async () => {
    const other = await api.createProject();
    await publish(other.client, 'theirs', { items: items('a') }).expect(201);
    await add(other.client, { traceId: 't', spanId: 'good' }, 'theirs').expect(404);
    await add(other.client, { traceId: 't', spanId: 'good' }, 'spans').expect(404);
  });
});

it('keeps datasets of different projects apart', async () => {
  const [a, b] = [await api.createProject(), await api.createProject()];
  await publish(a.client, 'shared-name', { items: items('a') }).expect(201);
  for (const path of ['', '/versions/1']) {
    await b.client.get(`/v1/datasets/shared-name${path}`).expect(404);
  }
  for (const path of ['', '/shared-name/versions', '/shared-name/versions/1/items']) {
    const res = await b.client.get(`/v1/datasets${path}`).expect(200);
    expect(res.body).toEqual({ data: [], nextCursor: null });
  }
  const own = await publish(b.client, 'shared-name', { items: items('b') }).expect(201);
  expect(own.body).toMatchObject({ version: 1 });
  const list = await a.client.get('/v1/datasets').expect(200);
  expect((list.body as Page<Dataset>).data).toMatchObject([{ id: 'shared-name', itemCount: 1 }]);
  expect(await listItems(a.client, 'shared-name/versions/1')).toMatchObject([{ key: 'a' }]);
});
