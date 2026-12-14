import { once } from 'node:events';
import { Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';

/**
 * Connection for request-path commands (enqueue, rate limit, readiness). It fails fast instead of
 * buffering while Redis is down, so a request gets a 503 rather than hanging.
 */
export class RedisClient extends Redis implements OnModuleInit, OnApplicationShutdown {
  constructor(url: string) {
    super(url, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 3_000,
    });
    const logger = new Logger(RedisClient.name);
    this.on('error', (error) => {
      logger.error({ err: error }, 'Redis connection error');
    });
  }

  /**
   * Waits until the connection is ready or an attempt has failed. If Redis is down the API still
   * starts, because queries do not need it, and ioredis keeps reconnecting.
   */
  async onModuleInit(): Promise<void> {
    if (this.status !== 'ready') await once(this, 'ready').catch(() => undefined);
  }

  onApplicationShutdown(): void {
    this.disconnect();
  }
}
