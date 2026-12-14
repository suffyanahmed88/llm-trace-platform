import { describe, expect, it } from 'vitest';
import { loadApiConfig, loadCoreConfig } from './config.js';

const env = {
  DATABASE_URL: 'postgres://app:long-random-value@db.internal:5432/llmtrace',
  REDIS_URL: 'redis://:long-random-value@redis.internal:6379/0',
  ADMIN_TOKEN: 'x'.repeat(32),
};

const local = {
  DATABASE_URL: 'postgres://llmtrace:llmtrace@localhost:55432/llmtrace',
  REDIS_URL: 'redis://localhost:56379/0',
};

describe('configuration', () => {
  it('applies defaults, treating an unset NODE_ENV as production', () => {
    expect(loadApiConfig(env)).toMatchObject({
      NODE_ENV: 'production',
      PORT: 4100,
      CORS_ORIGINS: [],
    });
  });

  it.each([undefined, '', 'short'])('refuses to start the API with ADMIN_TOKEN=%j', (token) => {
    expect(() => loadApiConfig({ ...env, NODE_ENV: 'development', ADMIN_TOKEN: token })).toThrow(
      /ADMIN_TOKEN/,
    );
  });

  it('does not require the admin token for the worker', () => {
    expect(() => loadCoreConfig({ ...env, ADMIN_TOKEN: undefined })).not.toThrow();
  });

  it('accepts local credentials in development only', () => {
    expect(() => loadCoreConfig({ ...local, NODE_ENV: 'development' })).not.toThrow();
    expect(() => loadCoreConfig(local)).toThrow(/DATABASE_URL.*\n.*REDIS_URL/);
  });

  it('parses the CORS allow-list and rejects wildcards', () => {
    const CORS_ORIGINS = 'https://a.example, http://localhost:3000';
    expect(loadApiConfig({ ...env, CORS_ORIGINS }).CORS_ORIGINS).toEqual([
      'https://a.example',
      'http://localhost:3000',
    ]);
    expect(() => loadApiConfig({ ...env, CORS_ORIGINS: '*' })).toThrow(/CORS_ORIGINS/);
  });

  it('never echoes the rejected value', () => {
    const load = () => loadApiConfig({ ...env, ADMIN_TOKEN: 'weak-secret' });
    expect(load).toThrow(/Invalid environment/);
    expect(load).not.toThrow(/weak-secret/);
  });
});
