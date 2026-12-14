import { randomUUID } from 'node:crypto';
import { type OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiKeysRepository } from '../src/projects/api-keys.repository.js';
import { sha256 } from '../src/auth/api-key.js';
import { createOpenApiDocument } from '../src/openapi.js';
import { Harness, type TestProject } from './harness.js';

let api: Harness;
let project: TestProject;

beforeAll(async () => {
  api = await Harness.start();
  project = await api.createProject();
});

afterAll(() => api.stop());

const authenticate = (key: string) => api.app.get(ApiKeysRepository).authenticate(sha256(key));

/** Every operation the application exposes, so new routes are covered without editing the test. */
function operations(document: OpenAPIObject): [method: string, path: string][] {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    Object.keys(item).map((method): [string, string] => [
      method,
      path.replace(/\{\w+\}/g, randomUUID()),
    ]),
  );
}

describe('route protection', () => {
  const PUBLIC = ['/health/live', '/health/ready'];

  it('rejects anonymous requests on every route except health', async () => {
    const all = operations(createOpenApiDocument(api.app));
    const guarded = all.filter(([, path]) => !PUBLIC.includes(path));
    expect(all.length - guarded.length).toBe(PUBLIC.length);
    expect(guarded.length).toBeGreaterThan(0);

    for (const [method, path] of guarded) {
      const res = await request(api.app.getHttpServer())[method as 'get'](path);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('does not accept a project key on admin routes', async () => {
    const admin = operations(createOpenApiDocument(api.app)).filter(([, path]) =>
      path.startsWith('/v1/admin/'),
    );
    expect(admin.length).toBeGreaterThan(0);
    for (const [method, path] of admin) {
      const res = await request(api.app.getHttpServer())
        [method as 'get'](path)
        .auth(project.apiKey.key, { type: 'bearer' });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('returns the standard error body with a challenge header', async () => {
    const res = await request(api.app.getHttpServer()).get('/v1/admin/projects').expect(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(res.body).toMatchObject({ error: { code: 'unauthorized' } });
  });
});

describe('projects', () => {
  it('validates input', async () => {
    const res = await api.admin.post('/v1/admin/projects', { name: '', extra: 1 }).expect(400);
    expect(res.body).toMatchObject({
      error: { code: 'validation_failed', details: [{ path: 'name' }, { path: '' }] },
    });
    await api.admin.post('/v1/admin/projects', { name: 'nul\u0000' }).expect(400);
  });

  it('pages through projects without overlap', async () => {
    await api.createProject();
    const first = await api.admin.get('/v1/admin/projects?limit=1').expect(200);
    const { data, nextCursor } = first.body as { data: { id: string }[]; nextCursor: string };
    const second = await api.admin
      .get(`/v1/admin/projects?limit=1&cursor=${nextCursor}`)
      .expect(200);
    expect((second.body as { data: { id: string }[] }).data[0]?.id).not.toBe(data[0]?.id);

    await api.admin.get('/v1/admin/projects?limit=101').expect(400);
    const invalid = await api.admin.get('/v1/admin/projects?cursor=x').expect(400);
    expect(invalid.body).toMatchObject({ error: { code: 'invalid_cursor' } });
  });
});

describe('API keys', () => {
  const keysPath = () => `/v1/admin/projects/${project.id}/api-keys`;

  it('stores only a hash and never returns the key again', async () => {
    const { rows } = await api.db.query<{ row: string }>(
      'SELECT api_keys::text AS row FROM api_keys WHERE id = $1',
      [project.apiKey.id],
    );
    expect(rows[0]?.row).not.toContain(project.apiKey.key);

    const list = await api.admin.get(keysPath()).expect(200);
    expect(list.text).toContain(project.apiKey.displayPrefix);
    expect(list.text).not.toContain(project.apiKey.key);
  });

  it('resolves a key to its own project and records use', async () => {
    const context = await authenticate(project.apiKey.key);
    expect(context).toEqual({ projectId: project.id, apiKeyId: project.apiKey.id });
    const list = await api.admin.get(keysPath());
    expect((list.body as { data: { lastUsedAt: string | null }[] }).data[0]?.lastUsedAt).not.toBe(
      null,
    );
  });

  it('tells a key which project it belongs to', async () => {
    const res = await project.client.get('/v1/project').expect(200);
    expect(res.body).toMatchObject({ id: project.id, name: 'Test project' });
  });

  it('stops resolving a key once it is revoked, and revoking twice is harmless', async () => {
    const other = await api.createProject();
    const path = `/v1/admin/projects/${other.id}/api-keys/${other.apiKey.id}`;
    await Promise.all([api.admin.delete(path).expect(204), api.admin.delete(path).expect(204)]);
    expect(await authenticate(other.apiKey.key)).toBeUndefined();
    expect(await authenticate(project.apiKey.key)).toBeDefined();
  });

  it("cannot revoke a key through another project's path", async () => {
    const other = await api.createProject();
    await api.admin
      .delete(`/v1/admin/projects/${other.id}/api-keys/${project.apiKey.id}`)
      .expect(404);
    expect(await authenticate(project.apiKey.key)).toBeDefined();
  });

  it('returns 404 for an unknown project', async () => {
    const path = `/v1/admin/projects/${randomUUID()}/api-keys`;
    await api.admin.post(path, { name: 'x' }).expect(404);
    await api.admin.get(path).expect(404);
  });
});
