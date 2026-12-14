import { Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';

/**
 * Connection for request-path commands (enqueue, rate limit, readiness). It fails fast instead of
 * buffering while Redis is down, so a request gets a 503 rather than hanging.
 */
export class RedisClient extends Redis implements OnModuleInit, OnApplicationShutdown {
  constructor(url: string) {
    super(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 3_000,
    });
    const logger = new Logger(RedisClient.name);
    this.on('error', (error) => {
      logger.error({ err: error }, 'Redis connection error');
    });
  }

  /** Waits for the first attempt only. If it fails, queries still work and ioredis keeps retrying. */
  async onModuleInit(): Promise<void> {
    await this.connect().catch(() => undefined);
  }

  onApplicationShutdown(): void {
    this.disconnect();
  }
}
