import { Inject, Injectable } from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../config/config.js';
import { RedisClient } from '../redis/redis.js';

/**
 * GCRA, a token bucket that stores one timestamp per caller: the time at which the bucket would be
 * full again. It allows a burst of `limit` requests and then one every `period / limit`.
 *
 * A script keeps the read and the write atomic across API instances, and the Redis clock avoids
 * skew between them. The key expires as soon as the bucket is full, so idle callers cost nothing.
 */
const GCRA = `
local limit = tonumber(ARGV[1])
local period = tonumber(ARGV[2])
local time = redis.call('TIME')
local now = time[1] * 1000 + time[2] / 1000
local interval = period / limit
local full_at = math.max(now, tonumber(redis.call('GET', KEYS[1]) or now)) + interval
local wait = full_at - period - now
if wait > 0 then
  return {0, 0, math.ceil(wait)}
end
redis.call('SET', KEYS[1], string.format('%.3f', full_at), 'PX', math.ceil(full_at - now))
return {1, math.floor(-wait / interval), 0}
`;

const PERIOD_MS = 60_000;

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

@Injectable()
export class RateLimiter {
  constructor(
    private readonly redis: RedisClient,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async consume(caller: string): Promise<RateLimitDecision> {
    const limit = this.config.RATE_LIMIT_PER_MINUTE;
    const key = `${this.config.REDIS_PREFIX}:rate-limit:${caller}`;
    const reply = await this.redis.eval(GCRA, 1, key, limit, PERIOD_MS);
    const [allowed, remaining, retryAfterMs] = reply as [number, number, number];
    return { allowed: allowed === 1, limit, remaining, retryAfterMs };
  }
}
