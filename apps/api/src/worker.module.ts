import { type DynamicModule, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { WORKER_CONFIG, type WorkerConfig } from './config/config.js';
import { CoreModule } from './core.module.js';
import { Database } from './database/database.js';
import { HEALTH_CHECKS, type HealthChecks, HealthController } from './health/health.controller.js';
import { IngestRepository } from './ingest/ingest.repository.js';
import { IngestWorker } from './ingest/ingest.worker.js';
import { requestId } from './common/request-id.js';

@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [CoreModule.register(config)],
      controllers: [HealthController],
      providers: [
        { provide: WORKER_CONFIG, useValue: config },
        {
          provide: HEALTH_CHECKS,
          inject: [Database, IngestWorker],
          useFactory: (db: Database, worker: IngestWorker): HealthChecks => ({
            postgres: () => db.query('SELECT 1'),
            queue: () => worker.assertRunning(),
          }),
        },
        IngestRepository,
        IngestWorker,
      ],
    };
  }
}

/**
 * Builds the worker, which serves only health checks over HTTP. It takes jobs from the moment it
 * is initialized. Tests start workers with the same function.
 */
export async function createWorker(config: WorkerConfig): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(WorkerModule.register(config), {
    bodyParser: false,
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app.disable('x-powered-by');
  app.use(requestId);
  app.enableShutdownHooks();
  return app;
}
