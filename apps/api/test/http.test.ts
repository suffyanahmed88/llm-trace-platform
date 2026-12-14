import { type NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createWorker } from '../src/worker.module.js';
import { testConfig } from './env.js';

let app: NestExpressApplication;
const http = () => request(app.getHttpServer());

beforeAll(async () => {
  app = await createApp(
    testConfig({ MAX_BODY_BYTES: '1000', CORS_ORIGINS: 'https://dashboard.example' }),
  );
  await app.init();
});

afterAll(() => app.close());

describe('health', () => {
  it('reports liveness', async () => {
    await http().get('/health/live').expect(200, { status: 'ok' });
  });

  it('reports readiness of both dependencies', async () => {
    await http()
      .get('/health/ready')
      .expect(200, { status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  });

  it('reports the health of the worker', async () => {
    const worker = await createWorker(testConfig());
    await worker.init();
    try {
      await request(worker.getHttpServer())
        .get('/health/ready')
        .expect(200, { status: 'ok', checks: { postgres: 'up', queue: 'up' } });
    } finally {
      await worker.close();
    }
  });

  it('is live but not ready when Redis and Postgres are unreachable', async () => {
    const broken = await createApp(
      testConfig({
        REDIS_URL: 'redis://127.0.0.1:1',
        DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none',
      }),
    );
    await broken.init();
    try {
      const server = request(broken.getHttpServer());
      await server.get('/health/live').expect(200);
      await server
        .get('/health/ready')
        .expect(503, { status: 'unavailable', checks: { postgres: 'down', redis: 'down' } });
    } finally {
      await broken.close();
    }
  });
});

describe('HTTP conventions', () => {
  it('renders unknown routes in the error format', async () => {
    const res = await http().get('/nope').set('x-request-id', 'req-1').expect(404);
    expect(res.body).toMatchObject({ error: { code: 'not_found', requestId: 'req-1' } });
    expect(res.headers['x-request-id']).toBe('req-1');
  });

  it('replaces a malformed request ID', async () => {
    const res = await http().get('/health/live').set('x-request-id', 'bad id{}');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects malformed and oversized JSON', async () => {
    const post = () => http().post('/nope').set('content-type', 'application/json');
    const malformed = await post().send('{').expect(400);
    expect(malformed.body).toMatchObject({ error: { code: 'bad_request' } });
    const oversized = await post()
      .send(JSON.stringify({ pad: 'x'.repeat(1000) }))
      .expect(413);
    expect(oversized.body).toMatchObject({ error: { code: 'payload_too_large' } });
  });

  it('sets security headers and allows only listed CORS origins', async () => {
    const allowed = await http().get('/health/live').set('origin', 'https://dashboard.example');
    expect(allowed.headers['access-control-allow-origin']).toBe('https://dashboard.example');
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');
    expect(allowed.headers['x-powered-by']).toBeUndefined();

    const other = await http().get('/health/live').set('origin', 'https://evil.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
});
