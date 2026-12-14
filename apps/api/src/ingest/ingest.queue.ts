import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { type ProjectId } from '../auth/principal.js';
import { ApiError } from '../common/errors.js';
import { API_CONFIG, type ApiConfig } from '../config/config.js';
import { RedisClient } from '../redis/redis.js';
import { type IngestBatch } from './ingest.schemas.js';

export const INGEST_QUEUE = 'ingest';

export interface IngestJob {
  /** Set by the server from the API key, never from the request body. */
  projectId: ProjectId;
  /** The request that delivered the batch, so worker logs can be traced back to it. */
  requestId: string;
  batch: IngestBatch;
}

/**
 * Dead letters are BullMQ's failed set rather than a second queue: the move there is atomic with
 * the last failed attempt, so a crash cannot lose a batch between two queues. Both limits bound
 * how much Redis memory they can hold.
 */
const DEAD_LETTER_RETENTION = { age: 14 * 24 * 60 * 60, count: 1_000 };

const OVERLOADED_RETRY_AFTER_SECONDS = 5;

@Injectable()
export class IngestQueue implements OnModuleDestroy {
  private readonly logger = new Logger(IngestQueue.name);
  private readonly queue: Queue<IngestJob>;

  constructor(
    private readonly redis: RedisClient,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {
    this.queue = new Queue<IngestJob>(INGEST_QUEUE, {
      connection: redis,
      prefix: config.REDIS_PREFIX,
      defaultJobOptions: {
        attempts: config.INGEST_MAX_ATTEMPTS,
        backoff: { type: 'exponential', delay: config.INGEST_RETRY_DELAY_MS, jitter: 0.5 },
        removeOnComplete: true,
        removeOnFail: DEAD_LETTER_RETENTION,
        stackTraceLimit: 1,
      },
    });
    this.queue.on('error', (error) => {
      this.logger.error({ err: error }, 'Ingest queue error');
    });
  }

  /** Resolves once Redis has the batch. Any failure becomes a 503 that the client can retry. */
  async add(job: IngestJob): Promise<string> {
    const batchId = randomUUID();
    let backlog: number;
    try {
      backlog = await this.pending();
      if (backlog < this.config.INGEST_MAX_BACKLOG) {
        await this.connected().add('batch', job, { jobId: batchId });
        return batchId;
      }
    } catch (error) {
      this.logger.error({ err: error, requestId: job.requestId }, 'Could not enqueue a batch');
      throw unavailable('The ingest queue is unavailable; retry the same batch');
    }
    this.logger.warn({ backlog, requestId: job.requestId }, 'Ingest backlog is full');
    throw unavailable('The ingest queue is full; retry the same batch');
  }

  /** Batches that are accepted but not stored yet. */
  async pending(): Promise<number> {
    return this.connected().getJobCountByTypes('wait', 'active', 'delayed');
  }

  async deadLetters(limit: number): Promise<{ total: number; jobs: Job<IngestJob>[] }> {
    const queue = this.connected();
    const [total, jobs] = await Promise.all([
      queue.getFailedCount(),
      queue.getFailed(0, limit - 1),
    ]);
    return { total, jobs };
  }

  /** Queues a dead letter again with a fresh set of attempts. False if there is no such batch. */
  retryDeadLetter(batchId: string): Promise<boolean> {
    return this.withDeadLetter(batchId, (job) => job.retry('failed', { resetAttemptsMade: true }));
  }

  /** Deletes a dead letter and its data for good. False if there is no such batch. */
  discardDeadLetter(batchId: string): Promise<boolean> {
    return this.withDeadLetter(batchId, (job) => job.remove());
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  /** BullMQ waits for a connection without a time limit, so requests check for one first. */
  private connected(): Queue<IngestJob> {
    if (this.redis.status !== 'ready') throw unavailable('The ingest queue is unavailable');
    return this.queue;
  }

  private async withDeadLetter(
    batchId: string,
    action: (job: Job<IngestJob>) => Promise<void>,
  ): Promise<boolean> {
    const job = await this.connected().getJob(batchId);
    if (job === undefined || !(await job.isFailed())) return false;
    try {
      await action(job);
      return true;
    } catch (error) {
      // Another operator acted on the same batch first.
      if (!(await job.isFailed())) return false;
      throw error;
    }
  }
}

const unavailable = (message: string) =>
  new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'ingest_unavailable', message, {
    retryAfterSeconds: OVERLOADED_RETRY_AFTER_SECONDS,
  });
