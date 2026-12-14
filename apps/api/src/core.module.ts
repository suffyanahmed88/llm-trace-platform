import { type DynamicModule, Global, Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { loggerOptions } from './common/logging.js';
import { CORE_CONFIG, type CoreConfig } from './config/config.js';
import { Database } from './database/database.js';
import { RedisClient } from './redis/redis.js';

/** Infrastructure shared by the API and the worker. */
@Global()
@Module({})
export class CoreModule {
  static register(config: CoreConfig): DynamicModule {
    return {
      module: CoreModule,
      imports: [LoggerModule.forRoot(loggerOptions(config.LOG_LEVEL))],
      providers: [
        { provide: CORE_CONFIG, useValue: config },
        { provide: RedisClient, useFactory: () => new RedisClient(config.REDIS_URL) },
        Database,
      ],
      exports: [CORE_CONFIG, RedisClient, Database],
    };
  }
}
