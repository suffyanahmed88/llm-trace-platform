import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { WORKER_CONFIG, type WorkerConfig } from './config/config.js';
import { CoreModule } from './core.module.js';
import { IngestRepository } from './ingest/ingest.repository.js';
import { IngestWorker } from './ingest/ingest.worker.js';

@Module({})
export class WorkerModule {
  static register(config: WorkerConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [CoreModule.register(config)],
      providers: [{ provide: WORKER_CONFIG, useValue: config }, IngestRepository, IngestWorker],
    };
  }
}

/** Starts consuming as soon as it resolves. Tests start workers with the same function. */
export async function startWorker(config: WorkerConfig): Promise<INestApplicationContext> {
  const app = await NestFactory.createApplicationContext(WorkerModule.register(config), {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  return app;
}
