import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import { DatabaseError } from 'pg';
import { describeError } from '../common/logging.js';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.js';
import { INGEST_QUEUE, type IngestJob } from './ingest.queue.js';
import { IngestRepository } from './ingest.repository.js';

/**
 * Stores queued batches. BullMQ delivers at least once: a worker that dies mid-batch has its job
 * picked up again, which is safe because storing a batch is idempotent.
 */
@Injectable()
export class IngestWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(IngestWorker.name);
  private worker?: Worker<IngestJob>;

  constructor(
    private readonly repository: IngestRepository,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker<IngestJob>(INGEST_QUEUE, (job) => this.process(job), {
      connection: { url: this.config.REDIS_URL, maxRetriesPerRequest: null },
      prefix: this.config.REDIS_PREFIX,
      concurrency: this.config.INGEST_CONCURRENCY,
    });
    this.worker.on('failed', (job, error) => {
      this.logFailure(job, error);
    });
    this.worker.on('error', (error) => {
      this.logger.error({ err: error }, 'Ingest worker error');
    });
  }

  /** Rejects if the loop that takes jobs from the queue has ended or cannot reach Redis. */
  async assertRunning(): Promise<void> {
    if (this.worker?.isRunning() !== true) throw new Error('The ingest worker is not running');
    await this.worker.waitUntilReady();
  }

  /** Stops taking jobs and waits for running ones. The database pool closes in a later phase. */
  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  private async process(job: Job<IngestJob>): Promise<void> {
    try {
      await this.repository.save(job.data.projectId, job.data.batch);
    } catch (error) {
      // BullMQ stores the message in Redis and operators see it, so it must not contain row data.
      const { message } = describeError(error);
      throw Object.assign(
        isPermanent(error) ? new UnrecoverableError(message) : new Error(message),
        { cause: error },
      );
    }
  }

  private logFailure(job: Job<IngestJob> | undefined, error: Error): void {
    const context = {
      batchId: job?.id,
      projectId: job?.data.projectId,
      requestId: job?.data.requestId,
      attempt: job?.attemptsMade,
      // The original error, still available in this process, has the useful stack.
      err: error.cause ?? error,
    };
    if (job?.finishedOn === undefined) {
      this.logger.warn(context, 'Batch failed and will be retried');
    } else {
      this.logger.error(context, 'Batch moved to dead letters');
    }
  }
}

/** Data exceptions, constraint violations and invalid SQL fail the same way on every attempt. */
export function isPermanent(error: unknown): boolean {
  return error instanceof DatabaseError && /^(22|23|42)/.test(error.code ?? '');
}
