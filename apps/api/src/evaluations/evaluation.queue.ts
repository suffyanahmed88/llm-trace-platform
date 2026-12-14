import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { type ProjectId } from '../auth/principal.js';
import { CORE_CONFIG, type CoreConfig } from '../config/config.js';
import { RedisClient } from '../redis/redis.js';

export const EVALUATION_QUEUE = 'evaluation';

/** Says only that a run may have work. What there is to do is in Postgres. */
export interface EvaluationJob {
  projectId: ProjectId;
  runId: string;
}

/**
 * Jobs are hints: a lost one is replaced by the sweep of the workers, and a duplicate finds nothing
 * to do. So there is no need to keep Redis and Postgres in step, or to keep failed jobs.
 */
@Injectable()
export class EvaluationQueue implements OnModuleDestroy {
  private readonly logger = new Logger(EvaluationQueue.name);
  private readonly queue: Queue<EvaluationJob>;

  constructor(
    private readonly redis: RedisClient,
    @Inject(CORE_CONFIG) config: CoreConfig,
  ) {
    this.queue = new Queue<EvaluationJob>(EVALUATION_QUEUE, {
      connection: redis,
      prefix: config.REDIS_PREFIX,
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
    });
    this.queue.on('error', (error) => {
      this.logger.error({ err: error }, 'Evaluation queue error');
    });
  }

  /** Never fails. `deduplicateBy` drops the job while another one with that name is waiting. */
  async notify(job: EvaluationJob, deduplicateBy?: string): Promise<void> {
    try {
      if (this.redis.status !== 'ready') throw new Error('Redis is not connected');
      const jobId = deduplicateBy && `${deduplicateBy}-${job.projectId}-${job.runId}`;
      await this.queue.add('score', job, { ...(jobId !== undefined && { jobId }) });
    } catch (error) {
      this.logger.warn({ err: error, runId: job.runId }, 'Could not announce evaluation work');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
