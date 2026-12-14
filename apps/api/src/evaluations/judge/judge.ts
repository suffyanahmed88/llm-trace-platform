import { setTimeout as sleep } from 'node:timers/promises';
import { JUDGE_SCALE, type ScorerOf, SCORER_VERSIONS } from '@llm-trace/contracts';
import { type ScoreOutcome, scoreError } from '../scorers.js';
import { buildJudgePrompt, type JudgeVerdict, parseVerdict, VERDICT_SCHEMA } from './prompt.js';
import { JudgeCallError, type JudgeProvider } from './provider.js';

const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 60_000;
/** Room for what a provider adds to the messages, such as the schema. */
const TOKEN_OVERHEAD = 1_000;

export interface TokenCount {
  inputTokens: number;
  outputTokens: number;
}

/** Keeps the spending of one run within its budget. */
export interface JudgeBudget {
  /** Sets aside the highest possible cost of a call. Returns undefined if the budget is used up. */
  reserve(atMost: TokenCount): Promise<string | undefined>;
  /** Replaces the reservation by what was really used. */
  settle(reservedUsd: string, used: TokenCount): Promise<void>;
}

export type JudgeOutcome =
  ScoreOutcome | { state: 'skipped'; code: 'budget_exhausted'; reason: string };

export interface JudgeOptions {
  maxOutputTokens: number;
  timeoutMs: number;
  retryDelayMs: number;
}

/** Asks the provider for a verdict, with bounded attempts and within the budget. */
export class Judge {
  /** The longest time that `evaluate` can take. */
  readonly maxDurationMs: number;

  constructor(
    readonly provider: JudgeProvider,
    private readonly options: JudgeOptions,
  ) {
    this.maxDurationMs = MAX_ATTEMPTS * (options.timeoutMs + MAX_WAIT_MS);
  }

  async evaluate(
    scorer: ScorerOf<'llm_judge'>,
    subject: { input: unknown; expected: unknown; output: unknown },
    budget: JudgeBudget,
  ): Promise<JudgeOutcome> {
    if (scorer.version !== SCORER_VERSIONS.llm_judge) {
      return scoreError('scorer_version', 'This version of the judge is no longer available');
    }
    const { maxOutputTokens } = this.options;
    const request = {
      ...buildJudgePrompt(scorer.rubric, subject),
      schema: VERDICT_SCHEMA,
      maxOutputTokens,
    };
    // A token is at least one byte, so this is never too low.
    const inputTokens = Buffer.byteLength(request.system + request.user) + TOKEN_OVERHEAD;

    let problem = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const reserved = await budget.reserve({ inputTokens, outputTokens: maxOutputTokens });
      if (reserved === undefined) {
        return {
          state: 'skipped',
          code: 'budget_exhausted',
          reason: 'The judge budget of the run does not cover another call',
        };
      }
      try {
        const response = await this.provider.complete(request);
        await budget.settle(reserved, response);
        const verdict = parseVerdict(response.text);
        if (verdict !== undefined) return toScore(verdict, scorer.passAt);
        problem = 'The judge did not answer in the agreed format';
      } catch (error) {
        if (!(error instanceof JudgeCallError)) throw error;
        const { isRetryable, mayBeBilled, retryAfterMs } = error.options;
        if (!mayBeBilled) await budget.settle(reserved, { inputTokens: 0, outputTokens: 0 });
        problem = error.message;
        if (!isRetryable || (retryAfterMs ?? 0) > MAX_WAIT_MS) break;
        if (attempt < MAX_ATTEMPTS) await sleep(this.waitMs(attempt, retryAfterMs));
      }
    }
    return scoreError('judge_failed', problem);
  }

  /** At least as long as the provider asked for, otherwise exponential with jitter. */
  private waitMs(attempt: number, retryAfterMs = 0): number {
    const delay = this.options.retryDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random() / 2);
    return Math.min(MAX_WAIT_MS, Math.max(delay, retryAfterMs));
  }
}

const toScore = ({ score, reason }: JudgeVerdict, passAt: number): ScoreOutcome => ({
  state: 'scored',
  value: (score - JUDGE_SCALE.min) / (JUDGE_SCALE.max - JUDGE_SCALE.min),
  passed: score >= passAt,
  reason,
});
