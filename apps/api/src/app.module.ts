import {
  type DynamicModule,
  Inject,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core';
import { json } from 'express';
import { AuthGuard } from './auth/auth.guard.js';
import { ErrorFilter, validationPipe } from './common/errors.js';
import { API_CONFIG, type ApiConfig } from './config/config.js';
import { CoreModule } from './core.module.js';
import { Database } from './database/database.js';
import { DatasetsController } from './datasets/datasets.controller.js';
import { DatasetsRepository } from './datasets/datasets.repository.js';
import { ComparisonController } from './evaluations/comparison.controller.js';
import { ComparisonRepository } from './evaluations/comparison.repository.js';
import { EvaluationQueue } from './evaluations/evaluation.queue.js';
import { EvaluationsController } from './evaluations/evaluations.controller.js';
import { RunsRepository } from './evaluations/runs.repository.js';
import { HEALTH_CHECKS, type HealthChecks, HealthController } from './health/health.controller.js';
import { DeadLettersController } from './ingest/dead-letters.controller.js';
import { IngestController } from './ingest/ingest.controller.js';
import { IngestQueue } from './ingest/ingest.queue.js';
import { MetricsController } from './metrics/metrics.controller.js';
import { MetricsRepository } from './metrics/metrics.repository.js';
import { PricesController } from './prices/prices.controller.js';
import { PricesRepository } from './prices/prices.repository.js';
import { ApiKeysRepository } from './projects/api-keys.repository.js';
import { CurrentProjectController } from './projects/current-project.controller.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsRepository } from './projects/projects.repository.js';
import { RateLimitGuard } from './rate-limit/rate-limit.guard.js';
import { RateLimiter } from './rate-limit/rate-limiter.js';
import { RedisClient } from './redis/redis.js';
import { TracesController } from './traces/traces.controller.js';
import { TracesRepository } from './traces/traces.repository.js';

@Module({})
export class AppModule implements NestModule {
  constructor(@Inject(API_CONFIG) private readonly config: ApiConfig) {}

  static register(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.register(config)],
      controllers: [
        HealthController,
        ProjectsController,
        CurrentProjectController,
        PricesController,
        DeadLettersController,
        IngestController,
        TracesController,
        MetricsController,
        DatasetsController,
        EvaluationsController,
        ComparisonController,
      ],
      providers: [
        { provide: API_CONFIG, useValue: config },
        {
          provide: HEALTH_CHECKS,
          inject: [Database, RedisClient],
          useFactory: (db: Database, redis: RedisClient): HealthChecks => ({
            postgres: () => db.query('SELECT 1'),
            redis: () => redis.ping(),
          }),
        },
        ApiKeysRepository,
        ProjectsRepository,
        PricesRepository,
        IngestQueue,
        TracesRepository,
        MetricsRepository,
        DatasetsRepository,
        EvaluationQueue,
        RunsRepository,
        ComparisonRepository,
        RateLimiter,
        // Order matters: the rate limit applies to the principal that AuthGuard established.
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_PIPE, useFactory: validationPipe },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    // Parsed here rather than by Nest's built-in parser so that rejected bodies are logged too.
    consumer.apply(json({ limit: this.config.MAX_BODY_BYTES })).forRoutes('{*path}');
  }
}
