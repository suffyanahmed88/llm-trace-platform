import { setTimeout as sleep } from 'node:timers/promises';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { describeError } from '../common/logging.js';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.js';
import { EVALUATION_QUEUE, type EvaluationJob, EvaluationQueue } from './evaluation.queue.js';
import { Judge, type JudgeOutcome } from './judge/judge.js';
import { score, isJudge, needsTrace, scoreError } from './scorers.js';
import {
  type ClaimedScore,
  type RunToScore,
  ScoringRepository,
  type TokenPrice,
} from './scoring.repository.js';

const BATCH_SIZE = 100;
const BATCH_LEASE_MS = 60_000;
const SWEEP_LIMIT = 100;
/** Times that a score is started before it counts as the cause of the crashes. */
const MAX_STARTS = 3;
const TRACE_POLL_MS = 1_000;
const TRACE_TIMEOUT_MS = 2 * 60_000;

/**
 * Scores the results of evaluation runs. The pending rows in Postgres are the list of work, and
 * taking one is an atomic claim for a limited time. Duplicate jobs and several workers therefore
 * do not score anything twice, and work that a crashed worker left behind becomes available again.
 */
@Injectable()
export class ScoringWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ScoringWorker.name);
  private worker?: Worker<EvaluationJob>;
  private sweeping?: Promise<void>;
  private sweepTimer?: NodeJS.Timeout;
  private isStopping = false;

  constructor(
    private readonly repository: ScoringRepository,
    private readonly queue: EvaluationQueue,
    private readonly judge: Judge,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker<EvaluationJob>(EVALUATION_QUEUE, (job) => this.process(job.data), {
      connection: { url: this.config.REDIS_URL, maxRetriesPerRequest: null },
      prefix: this.config.REDIS_PREFIX,
      concurrency: this.config.EVALUATION_CONCURRENCY,
    });
    this.worker.on('failed', (job, error) => {
      // The scores are still pending, so the sweep brings the run back.
      this.logger.error({ err: error, ...job?.data }, 'Scoring stopped and will be resumed');
    });
    this.worker.on('error', (error) => {
      this.logger.error({ err: error }, 'Scoring worker error');
    });
    this.sweepTimer = setInterval(() => {
      this.sweeping ??= this.sweep().finally(() => {
        delete this.sweeping;
      });
    }, this.config.EVALUATION_SWEEP_INTERVAL_MS);
  }

  async assertRunning(): Promise<void> {
    if (this.worker?.isRunning() !== true) throw new Error('The scoring worker is not running');
    await this.worker.waitUntilReady();
  }

  /** Finishes the scores that were started and leaves the rest to other workers. */
  async onModuleDestroy(): Promise<void> {
    this.isStopping = true;
    clearInterval(this.sweepTimer);
    await this.sweeping;
    await this.worker?.close();
  }

  /** Finds work without a job: after a crash, a lost job, or a wait for a trace. */
  private async sweep(): Promise<void> {
    try {
      for (const run of await this.repository.findRunsWithDueScores(SWEEP_LIMIT)) {
        await this.queue.notify(run, 'sweep');
      }
    } catch (error) {
      this.logger.error({ err: error }, 'Could not look for unfinished scores');
    }
  }

  private async process(job: EvaluationJob): Promise<void> {
    const run = await this.repository.findRun(job);
    if (run === undefined) return;
    await this.eachBatch(run, false, (claimed) => this.scoreBatch(run, claimed));
    if (!run.scorers.some(isJudge)) return;
    const price = this.judge.provider.isFree
      ? { input: '0', output: '0' }
      : await this.repository.findPrice(this.judge.provider.model);
    await this.eachBatch(run, true, async (claimed) => {
      // Waits for all of them even if one fails, because the others may have been paid for.
      const results = await Promise.allSettled(
        claimed.map((item) => this.judgeOne(run, item, price)),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed !== undefined) throw failed.reason;
    });
  }

  private async eachBatch(
    run: RunToScore,
    forJudge: boolean,
    handle: (claimed: ClaimedScore[]) => Promise<void>,
  ): Promise<void> {
    const options = {
      isJudge: forJudge,
      limit: forJudge ? this.config.JUDGE_CONCURRENCY : BATCH_SIZE,
      // Longer than the work can take, so that a slow judge is not called twice.
      leaseMs: BATCH_LEASE_MS + (forJudge ? this.judge.maxDurationMs : 0),
      traceScorers: run.scorers.filter(needsTrace).map((scorer) => scorer.name),
    };
    while (!this.isStopping) {
      const claimed = await this.repository.claim(run, options);
      if (claimed.length === 0) return;
      await handle(claimed);
    }
  }

  private async scoreBatch(run: RunToScore, claimed: ClaimedScore[]): Promise<void> {
    const waiting = claimed.filter((item) => this.mustWaitForTrace(run, item));
    const ready = claimed.filter((item) => !waiting.includes(item));
    await this.repository.save(
      run,
      ready.map((item) => ({ ...keyOf(item), outcome: this.scoreOne(run, item) })),
    );
    await this.repository.postpone(run, waiting, TRACE_POLL_MS);
  }

  private mustWaitForTrace(run: RunToScore, item: ClaimedScore): boolean {
    const scorer = scorerOf(run, item);
    return (
      scorer !== undefined &&
      needsTrace(scorer) &&
      item.traceId !== null &&
      item.trace === null &&
      item.age < TRACE_TIMEOUT_MS
    );
  }

  private scoreOne(run: RunToScore, item: ClaimedScore): JudgeOutcome {
    const scorer = scorerOf(run, item);
    if (item.attempts > MAX_STARTS) return GAVE_UP;
    if (scorer === undefined || isJudge(scorer)) return UNKNOWN_SCORER;
    try {
      return score(scorer, { ...item, trace: item.trace ?? undefined });
    } catch (error) {
      this.logger.error({ err: error, runId: run.id, scorer: scorer.name }, 'A scorer failed');
      return scoreError('scorer_failed', 'The scorer failed unexpectedly');
    }
  }

  private async judgeOne(
    run: RunToScore,
    item: ClaimedScore,
    price: TokenPrice | undefined,
  ): Promise<void> {
    const outcome = await this.askJudge(run, item, price);
    await this.insist(() => this.repository.save(run, [{ ...keyOf(item), outcome }]));
  }

  private async askJudge(
    run: RunToScore,
    item: ClaimedScore,
    price: TokenPrice | undefined,
  ): Promise<JudgeOutcome> {
    const { provider } = this.judge;
    const scorer = scorerOf(run, item);
    if (item.attempts > MAX_STARTS) return GAVE_UP;
    if (scorer === undefined || !isJudge(scorer)) return UNKNOWN_SCORER;
    if (provider.name !== run.judgeProvider || provider.model !== run.judgeModel) {
      // Scores of two judges in one run could not be compared.
      return scoreError('judge_changed', 'The judge was changed after the run was created');
    }
    if (price === undefined) {
      return scoreError('judge_price_missing', 'The judge model has no price');
    }
    return this.judge.evaluate(scorer, item, {
      reserve: (atMost) => this.repository.reserve(run, price, atMost),
      settle: (reserved, used) =>
        this.insist(() => this.repository.settle(run, item, price, reserved, used)),
    });
  }

  /** The verdict may have been paid for, so a short database problem should not lose it. */
  private async insist(write: () => Promise<void>): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await write();
        return;
      } catch (error) {
        if (attempt === 5) throw error;
        this.logger.warn({ err: describeError(error), attempt }, 'Could not store a verdict yet');
        await sleep(500 * attempt);
      }
    }
  }
}

const GAVE_UP = scoreError('worker_crashed', 'Scoring was interrupted several times');
const UNKNOWN_SCORER = scoreError('scorer_unknown', 'The run does not define this scorer');

const keyOf = ({ itemKey, scorer }: ClaimedScore) => ({ itemKey, scorer });

const scorerOf = (run: RunToScore, item: ClaimedScore) =>
  run.scorers.find((scorer) => scorer.name === item.scorer);
