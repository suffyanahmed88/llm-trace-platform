import { type Scorer } from '@llm-trace/contracts';
import { Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { Database } from '../database/database.js';
import { type EvaluationJob } from './evaluation.queue.js';
import { type JudgeOutcome, type TokenCount } from './judge/judge.js';
import { type TraceFacts } from './scorers.js';

export interface RunToScore {
  projectId: ProjectId;
  id: string;
  scorers: Scorer[];
  judgeProvider: string | null;
  judgeModel: string | null;
}

export interface ScoreKey {
  itemKey: string;
  scorer: string;
}

export interface ClaimedScore extends ScoreKey {
  /** How often the score was taken, including this time. */
  attempts: number;
  input: unknown;
  expected: unknown;
  output: unknown;
  traceId: string | null;
  /** Milliseconds since the result was stored. */
  age: number;
  /** null until the whole trace is stored. */
  trace: TraceFacts | null;
}

/** Prices as decimal strings in US dollars for a million tokens. */
export interface TokenPrice {
  input: string;
  output: string;
}

const PRICE_OF_TOKENS = (tokens: [string, string], price: [string, string]) =>
  `round((${tokens[0]}::numeric * ${price[0]}::numeric
        + ${tokens[1]}::numeric * ${price[1]}::numeric) / 1000000, 10)`;

/** What the workers read and write. */
@Injectable()
export class ScoringRepository {
  constructor(private readonly db: Database) {}

  async findRun({ projectId, runId }: EvaluationJob): Promise<RunToScore | undefined> {
    const { rows } = await this.db.query<RunToScore>(
      `SELECT project_id AS "projectId", id, scorers, judge_provider AS "judgeProvider",
              judge_model AS "judgeModel"
         FROM evaluation_runs WHERE project_id = $1 AND id = $2`,
      [projectId, runId],
    );
    return rows[0];
  }

  /** Runs with scores that nobody is working on, whatever the reason. */
  async findRunsWithDueScores(limit: number): Promise<EvaluationJob[]> {
    const { rows } = await this.db.query<EvaluationJob>(
      `SELECT DISTINCT project_id AS "projectId", run_id AS "runId"
         FROM evaluation_scores
        WHERE state = 'pending' AND due_at <= now()
        LIMIT $1`,
      [limit],
    );
    return rows;
  }

  /**
   * Takes pending scores for `leaseMs`. Until then no other worker gets them. A worker that dies
   * never gives them back, but they become due again when the time is over.
   */
  async claim(
    run: RunToScore,
    options: { isJudge: boolean; limit: number; leaseMs: number; traceScorers: string[] },
  ): Promise<ClaimedScore[]> {
    const { rows } = await this.db.query<ClaimedScore>(
      `WITH due AS (
         SELECT item_key, scorer
           FROM evaluation_scores
          WHERE project_id = $1 AND run_id = $2 AND is_judge = $3
            AND state = 'pending' AND due_at <= now()
          ORDER BY item_key, scorer
          LIMIT $4
            FOR UPDATE SKIP LOCKED
       ), claimed AS (
         UPDATE evaluation_scores s
            SET due_at = now() + $5 * interval '1 millisecond', attempts = s.attempts + 1
           FROM due
          WHERE s.project_id = $1 AND s.run_id = $2
            AND s.item_key = due.item_key AND s.scorer = due.scorer
         RETURNING s.item_key, s.scorer, s.attempts
       )
       SELECT c.item_key AS "itemKey", c.scorer, c.attempts, i.input, i.expected, r.output,
              r.trace_id AS "traceId",
              (extract(epoch FROM now() - r.created_at) * 1000)::double precision AS age,
              trace.facts AS trace
         FROM claimed c
         JOIN evaluation_results r
           ON r.project_id = $1 AND r.run_id = $2 AND r.item_key = c.item_key
         JOIN dataset_items i
           ON i.project_id = $1 AND i.dataset_id = r.dataset_id
          AND i.version = r.dataset_version AND i.key = c.item_key
         LEFT JOIN LATERAL (
           SELECT jsonb_build_object(
                    'latencyMs', extract(epoch FROM t.ended_at - t.started_at) * 1000,
                    'costUsd', trim_scale(sum(s.cost_usd))::text,
                    'unpricedSpans',
                      count(*) FILTER (WHERE s.type = 'llm' AND s.cost_usd IS NULL)) AS facts
             FROM traces t
             LEFT JOIN spans s ON s.project_id = t.project_id AND s.trace_id = t.id
            WHERE c.scorer = ANY($6)
              AND t.project_id = $1 AND t.id = r.trace_id AND t.ended_at IS NOT NULL
            GROUP BY t.started_at, t.ended_at
           HAVING count(s.id) >= coalesce(r.span_count, 0)
              AND count(s.id) FILTER (WHERE s.ended_at IS NULL) = 0
         ) trace ON true`,
      [
        run.projectId,
        run.id,
        options.isJudge,
        options.limit,
        options.leaseMs,
        options.traceScorers,
      ],
    );
    return rows;
  }

  /** Only changes pending scores, so a late or repeated result cannot replace an earlier one. */
  async save(run: RunToScore, outcomes: (ScoreKey & { outcome: JudgeOutcome })[]): Promise<void> {
    if (outcomes.length === 0) return;
    const rows = outcomes.map(({ outcome, ...key }) => ({ ...key, ...outcome }));
    await this.db.query(
      `UPDATE evaluation_scores s
          SET state = o.state, value = o.value, passed = o.passed, code = o.code,
              reason = o.reason, scored_at = now()
         FROM jsonb_to_recordset($3::jsonb) AS o(
           "itemKey" text, scorer text, state text, value double precision, passed boolean,
           code text, reason text)
        WHERE s.project_id = $1 AND s.run_id = $2 AND s.item_key = o."itemKey"
          AND s.scorer = o.scorer AND s.state = 'pending'`,
      [run.projectId, run.id, JSON.stringify(rows)],
    );
  }

  /** Gives scores back that have to wait. Waiting does not count as an attempt. */
  async postpone(run: RunToScore, keys: ScoreKey[], delayMs: number): Promise<void> {
    if (keys.length === 0) return;
    await this.db.query(
      `UPDATE evaluation_scores s
          SET due_at = now() + $4 * interval '1 millisecond', attempts = s.attempts - 1
         FROM jsonb_to_recordset($3::jsonb) AS k("itemKey" text, scorer text)
        WHERE s.project_id = $1 AND s.run_id = $2 AND s.item_key = k."itemKey"
          AND s.scorer = k.scorer AND s.state = 'pending'`,
      [
        run.projectId,
        run.id,
        JSON.stringify(keys.map(({ itemKey, scorer }) => ({ itemKey, scorer }))),
        delayMs,
      ],
    );
  }

  /** The price in effect now. */
  async findPrice(model: string): Promise<TokenPrice | undefined> {
    const { rows } = await this.db.query<TokenPrice>(
      `SELECT input_usd_per_million AS input, output_usd_per_million AS output
         FROM model_prices
        WHERE model = $1 AND effective_from <= now()
        ORDER BY effective_from DESC
        LIMIT 1`,
      [model],
    );
    return rows[0];
  }

  /**
   * Sets aside the highest possible cost of a call, if the budget covers it. One statement checks
   * and reserves, so calls in parallel cannot overspend together.
   */
  async reserve(
    run: RunToScore,
    price: TokenPrice,
    { inputTokens, outputTokens }: TokenCount,
  ): Promise<string | undefined> {
    const { rows } = await this.db.query<{ amount: string }>(
      `UPDATE evaluation_runs r
          SET judge_reserved_usd = r.judge_reserved_usd + a.amount
         FROM (SELECT ${PRICE_OF_TOKENS(['$3', '$4'], ['$5', '$6'])} AS amount) a
        WHERE r.project_id = $1 AND r.id = $2 AND r.state <> 'canceled'
          AND r.judge_cost_usd + r.judge_reserved_usd + a.amount <= r.judge_budget_usd
        RETURNING a.amount::text AS amount`,
      [run.projectId, run.id, inputTokens, outputTokens, price.input, price.output],
    );
    return rows[0]?.amount;
  }

  /** Replaces a reservation by the real cost, on the run and on the score that caused it. */
  async settle(
    run: RunToScore,
    { itemKey, scorer }: ScoreKey,
    price: TokenPrice,
    reservedUsd: string,
    { inputTokens, outputTokens }: TokenCount,
  ): Promise<void> {
    await this.db.query(
      `WITH cost AS (
         SELECT ${PRICE_OF_TOKENS(['$6', '$7'], ['$8', '$9'])} AS usd
       ), score AS (
         UPDATE evaluation_scores s
            SET judge_cost_usd = coalesce(s.judge_cost_usd, 0) + cost.usd,
                judge_input_tokens = coalesce(s.judge_input_tokens, 0) + $6::bigint,
                judge_output_tokens = coalesce(s.judge_output_tokens, 0) + $7::bigint
           FROM cost
          WHERE s.project_id = $1 AND s.run_id = $2 AND s.item_key = $3 AND s.scorer = $4
       )
       UPDATE evaluation_runs r
          SET judge_reserved_usd = r.judge_reserved_usd - $5::numeric,
              judge_cost_usd = r.judge_cost_usd + cost.usd
         FROM cost
        WHERE r.project_id = $1 AND r.id = $2`,
      [
        run.projectId,
        run.id,
        itemKey,
        scorer,
        reservedUsd,
        inputTokens,
        outputTokens,
        price.input,
        price.output,
      ],
    );
  }
}
