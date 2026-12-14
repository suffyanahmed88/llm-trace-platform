import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { getPrincipal } from '../auth/principal.js';
import { ApiError } from '../common/errors.js';
import { type RateLimitDecision, RateLimiter } from './rate-limiter.js';

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);

  constructor(private readonly limiter: RateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const principal = getPrincipal(http.getRequest<Request>());
    if (principal === undefined) return true;

    const caller = principal.kind === 'admin' ? 'admin' : `key:${principal.apiKeyId}`;
    let decision: RateLimitDecision;
    try {
      decision = await this.limiter.consume(caller);
    } catch (error) {
      // Fail open: the limit protects fairness, not access, and queries do not need Redis.
      this.logger.warn({ err: error }, 'Rate limit check failed; allowing the request');
      return true;
    }

    const res = http.getResponse<Response>();
    res.setHeader('x-ratelimit-limit', decision.limit);
    res.setHeader('x-ratelimit-remaining', decision.remaining);
    if (!decision.allowed) {
      throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, 'rate_limited', 'Too many requests', {
        retryAfterSeconds: Math.ceil(decision.retryAfterMs / 1000),
      });
    }
    return true;
  }
}
