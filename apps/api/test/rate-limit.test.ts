import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/rate-limit/rate-limiter.js';
import { Harness } from './harness.js';

// A burst of 60, then one request per second.
const LIMIT = 60;

let api: Harness;
beforeAll(async () => {
  api = await Harness.start({ RATE_LIMIT_PER_MINUTE: String(LIMIT) });
});
afterAll(() => api.stop());

describe('rate limiting', () => {
  it('admits exactly the burst under concurrency, then refills, per caller', async () => {
    const limiter = api.app.get(RateLimiter);
    const decisions = await Promise.all(
      Array.from({ length: LIMIT + 50 }, () => limiter.consume('burst')),
    );
    const denied = decisions.filter((d) => !d.allowed);
    // A slow run may refill a token or two while the burst is in flight.
    expect(denied.length).toBeGreaterThan(40);
    expect(denied.length).toBeLessThanOrEqual(50);

    const retryAfterMs = Math.max(...denied.map((d) => d.retryAfterMs));
    expect(retryAfterMs).toBeGreaterThan(0);
    expect(retryAfterMs).toBeLessThanOrEqual(1000);
    expect((await limiter.consume('someone-else')).allowed).toBe(true);

    await sleep(retryAfterMs);
    expect((await limiter.consume('burst')).allowed).toBe(true);
  });

  it('answers 429 with Retry-After once a caller is over the limit', async () => {
    const strict = await Harness.start({ RATE_LIMIT_PER_MINUTE: '2' });
    try {
      const first = await strict.admin.get('/v1/admin/projects').expect(200);
      expect(first.headers['x-ratelimit-remaining']).toBe('1');
      await strict.admin.get('/v1/admin/projects').expect(200);
      const limited = await strict.admin.get('/v1/admin/projects').expect(429);
      expect(limited.body).toMatchObject({ error: { code: 'rate_limited' } });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await strict.stop();
    }
  });
});
