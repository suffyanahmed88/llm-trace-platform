import { type DynamicModule, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { WORKER_CONFIG, type WorkerConfig } from './config/config.js';
import { CoreModule } from './core.module.js';
import { Database } from './database/database.js';
import { EvaluationQueue } from './evaluations/evaluation.queue.js';
import { FakeJudgeProvider } from './evaluations/judge/fake-provider.js';
import { Judge } from './evaluations/judge/judge.js';
import { OpenAiJudgeProvider } from './evaluations/judge/openai-provider.js';
import { ScoringRepository } from './evaluations/scoring.repository.js';
import { ScoringWorker } from './evaluations/scoring.worker.js';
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
          inject: [Database, IngestWorker, ScoringWorker],
          useFactory: (
            db: Database,
            ingest: IngestWorker,
            scoring: ScoringWorker,
          ): HealthChecks => ({
            postgres: () => db.query('SELECT 1'),
            queue: () => Promise.all([ingest.assertRunning(), scoring.assertRunning()]),
          }),
        },
        IngestRepository,
        IngestWorker,
        EvaluationQueue,
        ScoringRepository,
        { provide: Judge, useFactory: () => createJudge(config) },
        ScoringWorker,
      ],
    };
  }
}

function createJudge(config: WorkerConfig): Judge {
  const provider =
    config.JUDGE_PROVIDER === 'fake'
      ? new FakeJudgeProvider()
      : new OpenAiJudgeProvider({
          baseUrl: config.JUDGE_BASE_URL,
          apiKey: config.JUDGE_API_KEY,
          model: config.JUDGE_MODEL,
          timeoutMs: config.JUDGE_TIMEOUT_MS,
        });
  return new Judge(provider, {
    maxOutputTokens: config.JUDGE_MAX_OUTPUT_TOKENS,
    timeoutMs: config.JUDGE_TIMEOUT_MS,
    retryDelayMs: config.JUDGE_RETRY_DELAY_MS,
  });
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
