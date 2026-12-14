import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Harness } from './harness.js';

let api: Harness;
beforeAll(async () => {
  api = await Harness.start();
});
afterAll(() => api.stop());

const price = {
  inputUsdPerMillion: '0.10',
  outputUsdPerMillion: '12345678.123456',
  effectiveFrom: '2026-01-01T05:00:00+05:00',
};

it('keeps prices as exact decimals and rejects a second price for the same time', async () => {
  const body = { ...price, model: `model-${randomUUID()}` };
  const created = await api.admin.post('/v1/admin/model-prices', body).expect(201);
  expect(created.body).toMatchObject({
    model: body.model,
    inputUsdPerMillion: '0.1',
    outputUsdPerMillion: '12345678.123456',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  });

  const duplicate = await api.admin.post('/v1/admin/model-prices', body).expect(409);
  expect(duplicate.body).toMatchObject({ error: { code: 'price_exists' } });

  const list = await api.admin.get('/v1/admin/model-prices?limit=100').expect(200);
  const models = (list.body as { data: { model: string }[] }).data.map((p) => p.model);
  expect(models).toContain(body.model);
});

it.each([
  ['a floating-point number', { inputUsdPerMillion: 0.1 }],
  ['a negative price', { inputUsdPerMillion: '-1' }],
  ['exponent notation', { outputUsdPerMillion: '1e3' }],
  ['a timestamp Postgres cannot store', { effectiveFrom: '0000-01-01T00:00:00Z' }],
])('rejects %s', async (_name, override) => {
  const body = { ...price, model: 'any', ...override };
  await api.admin.post('/v1/admin/model-prices', body).expect(400);
});
