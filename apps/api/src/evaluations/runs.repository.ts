import {
  type EvaluationResult,
  type EvaluationResultListQuery,
  type EvaluationResultsInput,
  type EvaluationRun,
  type EvaluationRunDetail,
  type EvaluationRunInput,
  type ResultsAccepted,
  type Scorer,
  SCORER_VERSIONS,
  type ScorerSummary,
} from '@llm-trace/contracts';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { contentHash } from '../common/content-hash.js';
import { ApiError, notFound } from '../common/errors.js';
import { type Position } from '../common/pagination.js';
import { Database, type Queryable } from '../database/database.js';
import { isJudge } from './scorers.js';
import { wilsonInterval } from './statistics.js';

const MAX_OPEN_RUNS = 20;

export interface JudgeIdentity {
  provider: string;
  model: string;
  isFree: boolean;
}

type ScoreCounts = Pick<ScorerSummary, 'passed' | 'failed' | 'errors' | 'skipped' | 'pending'>;

interface RunRow extends Omit<EvaluationRun, 'state' | 'items' | 'scorers'> {
  state: 'open' | 'closed' | 'canceled';
  definitions: Scorer[];
  total: number;
  succeeded: number;
  failed: number;
  counts: Partial<Record<string, ScoreCounts>> | null;
}

const SELECT_RUNS = `
  SELECT r.id, r.dataset_id AS "datasetId", r.dataset_version AS "datasetVersion",
         jsonb_build_object('name', r.variant_name, 'model', r.variant_model,
                            'promptVersion', r.variant_prompt_version) AS variant,
         r.state, r.scorers AS definitions, v.item_count AS total,
         results.succeeded, results.failed, scores.counts,
         CASE WHEN r.judge_provider IS NOT NULL THEN jsonb_build_object(
           'provider', r.judge_provider, 'model', r.judge_model,
           'budgetUsd', trim_scale(r.judge_budget_usd)::text,
           'costUsd', trim_scale(r.judge_cost_usd)::text,
           'reservedUsd', trim_scale(r.judge_reserved_usd)::text) END AS judge,
         r.created_at AS "createdAt", r.finished_at AS "finishedAt"
    FROM evaluation_runs r
    JOIN dataset_versions v
      ON v.project_id = r.project_id AND v.dataset_id = r.dataset_id
     AND v.version = r.dataset_version
   CROSS JOIN LATERAL (
     SELECT (count(*) FILTER (WHERE error IS NULL))::integer AS succeeded,
            (count(*) FILTER (WHERE error IS NOT NULL))::integer AS failed
       FROM evaluation_results
      WHERE project_id = r.project_id AND run_id = r.id
   ) results
   CROSS JOIN LATERAL (
     SELECT jsonb_object_agg(scorer, counts) AS counts
       FROM (
         SELECT scorer, jsonb_build_object(
                  'passed', count(*) FILTER (WHERE passed),
                  'failed', count(*) FILTER (WHERE NOT passed),
                  'errors', count(*) FILTER (WHERE state = 'error'),
                  'skipped', count(*) FILTER (WHERE state = 'skipped'),
                  'pending', count(*) FILTER (WHERE state = 'pending')) AS counts
           FROM evaluation_scores
          WHERE project_id = r.project_id AND run_id = r.id
          GROUP BY scorer
       ) by_scorer
   ) scores`;

@Injectable()
export class RunsRepository {
  constructor(private readonly db: Database) {}

  /** Creates a run, or returns the existing one if the same request was sent before. */
  async create(
    projectId: ProjectId,
    runId: string,
    input: EvaluationRunInput,
    judge: JudgeIdentity,
  ): Promise<{ run: EvaluationRunDetail; created: boolean }> {
    const hash = contentHash(input);
    const created = await this.db.transaction(async (tx) => {
      if (await isRepeated(tx, projectId, runId, hash)) return false;
      const usesJudge = input.judgeBudgetUsd !== undefined;
      await requireVersion(tx, projectId, input);
      await requireRoomForRun(tx, projectId);
      if (usesJudge && !judge.isFree) await requirePrice(tx, judge.model);
      const scorers = input.scorers.map((scorer) => ({
        ...scorer,
        version: SCORER_VERSIONS[scorer.type],
      }));
      const inserted = await tx.query(
        `INSERT INTO evaluation_runs
           (project_id, id, dataset_id, dataset_version, variant_name, variant_model,
            variant_prompt_version, scorers, definition_hash, judge_provider, judge_model,
            judge_budget_usd)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (project_id, id) DO NOTHING
         RETURNING id`,
        [
          projectId,
          runId,
          input.datasetId,
          input.datasetVersion,
          input.variant.name,
          input.variant.model,
          input.variant.promptVersion,
          JSON.stringify(scorers),
          hash,
          usesJudge ? judge.provider : null,
          usesJudge ? judge.model : null,
          input.judgeBudgetUsd,
        ],
      );
      // Nothing is inserted if another request created the run in the meantime.
      return inserted.rows.length > 0 || !(await isRepeated(tx, projectId, runId, hash));
    });
    return { run: await this.get(projectId, runId), created };
  }

  async list(
    projectId: ProjectId,
    datasetId: string | undefined,
    limit: number,
    after?: Position,
  ): Promise<EvaluationRun[]> {
    const { rows } = await this.db.query<RunRow>(
      `${SELECT_RUNS}
        WHERE r.project_id = $1
          AND ($2::text IS NULL OR r.dataset_id = $2)
          AND ($3::timestamptz IS NULL OR (r.created_at, r.id) < ($3, $4))
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $5`,
      [projectId, datasetId, after?.at, after?.id, limit],
    );
    return rows.map(toRun);
  }

  /** Throws a 404 if the project has no such run. */
  async get(projectId: ProjectId, runId: string): Promise<EvaluationRunDetail> {
    const { rows } = await this.db.query<RunRow>(
      `${SELECT_RUNS} WHERE r.project_id = $1 AND r.id = $2`,
      [projectId, runId],
    );
    const row = rows[0];
    if (row === undefined) throw notFound('Evaluation run');
    return { ...toRun(row), definitions: row.definitions };
  }

  /** Stores results with one pending score for each scorer. The first result of an item stays. */
  async addResults(
    projectId: ProjectId,
    runId: string,
    { results }: EvaluationResultsInput,
  ): Promise<ResultsAccepted> {
    return this.db.transaction(async (tx) => {
      // The shared lock keeps the run open until the results are stored.
      const { rows } = await tx.query<{
        state: string;
        datasetId: string;
        version: number;
        scorers: Scorer[];
      }>(
        `SELECT state, dataset_id AS "datasetId", dataset_version AS version, scorers
           FROM evaluation_runs WHERE project_id = $1 AND id = $2
            FOR SHARE`,
        [projectId, runId],
      );
      const run = rows[0];
      if (run === undefined) throw notFound('Evaluation run');
      if (run.state !== 'open') {
        throw conflict('run_not_open', 'The run is finished and takes no more results');
      }

      const itemKeys = results.map((result) => result.itemKey);
      const known = await tx.query<{ key: string }>(
        `SELECT key FROM dataset_items
          WHERE project_id = $1 AND dataset_id = $2 AND version = $3 AND key = ANY($4)`,
        [projectId, run.datasetId, run.version, itemKeys],
      );
      const knownKeys = new Set(known.rows.map((row) => row.key));
      const unknown = results.flatMap(({ itemKey }, index) =>
        knownKeys.has(itemKey)
          ? []
          : [{ path: `results.${index}.itemKey`, message: 'is not in this dataset version' }],
      );
      if (unknown.length > 0) {
        throw new ApiError(HttpStatus.BAD_REQUEST, 'unknown_item', 'Unknown dataset items', {
          details: unknown.slice(0, 20),
        });
      }

      const toStore = results.map((result) => ({
        ...result,
        hash: contentHash(result).toString('hex'),
      }));
      // In key order, so that overlapping requests cannot deadlock.
      const inserted = await tx.query<{ itemKey: string; isFailed: boolean }>(
        `INSERT INTO evaluation_results
           (project_id, run_id, dataset_id, dataset_version, item_key, output, error, trace_id,
            span_count, content_hash)
         SELECT $1, $2, $3, $4, r."itemKey", r.output, r.error, r."traceId", r."spanCount",
                decode(r.hash, 'hex')
           FROM jsonb_to_recordset($5::jsonb) AS r(
             "itemKey" text, output jsonb, error text, "traceId" text, "spanCount" integer,
             hash text)
          ORDER BY r."itemKey" COLLATE "C"
         ON CONFLICT (project_id, run_id, item_key) DO NOTHING
         RETURNING item_key AS "itemKey", error IS NOT NULL AS "isFailed"`,
        [projectId, runId, run.datasetId, run.version, JSON.stringify(toStore)],
      );
      if (inserted.rows.length < results.length) {
        await requireSameResults(tx, projectId, runId, toStore);
      }
      await tx.query(
        `INSERT INTO evaluation_scores (project_id, run_id, item_key, scorer, is_judge)
         SELECT $1, $2, item_key, s.name, s."isJudge"
           FROM unnest($3::text[]) AS item_key
          CROSS JOIN jsonb_to_recordset($4::jsonb) AS s(name text, "isJudge" boolean)`,
        [
          projectId,
          runId,
          inserted.rows.filter((row) => !row.isFailed).map((row) => row.itemKey),
          JSON.stringify(run.scorers.map((s) => ({ name: s.name, isJudge: isJudge(s) }))),
        ],
      );
      return {
        accepted: inserted.rows.length,
        duplicates: results.length - inserted.rows.length,
      };
    });
  }

  /**
   * All items of the dataset version in their order, whether or not they have a result. Throws a
   * 404 if the project has no such run.
   */
  async listResults(
    projectId: ProjectId,
    runId: string,
    { only, cursor }: Pick<EvaluationResultListQuery, 'only' | 'cursor'>,
    limit: number,
  ): Promise<EvaluationResult[]> {
    const { rows } = await this.db.query<EvaluationResult>(
      `SELECT i.key AS "itemKey", i.position, i.input, i.expected,
              CASE WHEN res.item_key IS NULL THEN 'missing'
                   WHEN res.error IS NOT NULL THEN 'failed' ELSE 'succeeded' END AS status,
              res.output, res.error, res.trace_id AS "traceId",
              coalesce(scores.list, '[]') AS scores
         FROM evaluation_runs r
         JOIN dataset_items i
           ON i.project_id = r.project_id AND i.dataset_id = r.dataset_id
          AND i.version = r.dataset_version
         LEFT JOIN evaluation_results res
           ON res.project_id = r.project_id AND res.run_id = r.id AND res.item_key = i.key
        CROSS JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
                   'scorer', s.scorer, 'state', s.state, 'value', s.value, 'passed', s.passed,
                   'code', s.code, 'reason', s.reason,
                   'judgeCostUsd', trim_scale(s.judge_cost_usd)::text) ORDER BY s.scorer) AS list,
                 bool_and(coalesce(s.passed, false)) AS "allPassed"
            FROM evaluation_scores s
           WHERE s.project_id = r.project_id AND s.run_id = r.id AND s.item_key = i.key
        ) scores
        WHERE r.project_id = $1 AND r.id = $2 AND i.position > $3
          AND ($4::text IS NULL OR scores."allPassed" IS NOT TRUE)
        ORDER BY i.position
        LIMIT $5`,
      [projectId, runId, cursor ?? -1, only, limit],
    );
    // An empty page is fine for a run of this project, but not for an unknown one.
    if (rows.length === 0) await this.get(projectId, runId);
    return rows;
  }

  /** Stops taking results. Items without one stay missing. */
  async finish(projectId: ProjectId, runId: string): Promise<EvaluationRunDetail> {
    await this.db.query(
      `UPDATE evaluation_runs SET state = 'closed', finished_at = now()
        WHERE project_id = $1 AND id = $2 AND state = 'open'`,
      [projectId, runId],
    );
    const run = await this.get(projectId, runId);
    if (run.state === 'canceled') throw conflict('run_canceled', 'The run was canceled');
    return run;
  }

  /** Stops taking results and scoring them. Scores that exist already are kept. */
  async cancel(projectId: ProjectId, runId: string): Promise<EvaluationRunDetail> {
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ state: string }>(
        'SELECT state FROM evaluation_runs WHERE project_id = $1 AND id = $2 FOR UPDATE',
        [projectId, runId],
      );
      const state = rows[0]?.state;
      if (state === undefined || state === 'canceled') return;
      const stopped = await tx.query(
        `UPDATE evaluation_scores
            SET state = 'skipped', code = 'canceled', reason = 'The run was canceled'
          WHERE project_id = $1 AND run_id = $2 AND state = 'pending'
          RETURNING item_key`,
        [projectId, runId],
      );
      if (state === 'closed' && stopped.rows.length === 0) {
        throw conflict('run_completed', 'The run is already completed');
      }
      await tx.query(
        `UPDATE evaluation_runs SET state = 'canceled', finished_at = coalesce(finished_at, now())
          WHERE project_id = $1 AND id = $2`,
        [projectId, runId],
      );
    });
    return this.get(projectId, runId);
  }
}

const conflict = (code: string, message: string) =>
  new ApiError(HttpStatus.CONFLICT, code, message);

/** Throws a 409 if the ID belongs to a run with another definition. */
async function isRepeated(
  tx: Queryable,
  projectId: ProjectId,
  runId: string,
  hash: Buffer,
): Promise<boolean> {
  const { rows } = await tx.query<{ definitionHash: Buffer }>(
    `SELECT definition_hash AS "definitionHash" FROM evaluation_runs
      WHERE project_id = $1 AND id = $2`,
    [projectId, runId],
  );
  const existing = rows[0];
  if (existing === undefined) return false;
  if (!existing.definitionHash.equals(hash)) {
    throw conflict('run_exists', 'A run with this ID but another definition exists already');
  }
  return true;
}

async function requireVersion(
  tx: Queryable,
  projectId: ProjectId,
  { datasetId, datasetVersion }: EvaluationRunInput,
): Promise<void> {
  const { rows } = await tx.query(
    `SELECT version FROM dataset_versions
      WHERE project_id = $1 AND dataset_id = $2 AND version = $3`,
    [projectId, datasetId, datasetVersion],
  );
  if (rows.length === 0) throw notFound('Dataset version');
}

/** Not exact if runs are created at the same moment, which is fine for a safety limit. */
async function requireRoomForRun(tx: Queryable, projectId: ProjectId): Promise<void> {
  const { rows } = await tx.query<{ open: number }>(
    `SELECT count(*)::integer AS open FROM evaluation_runs
      WHERE project_id = $1 AND state = 'open'`,
    [projectId],
  );
  if ((rows[0]?.open ?? 0) >= MAX_OPEN_RUNS) {
    throw conflict(
      'too_many_open_runs',
      `A project has at most ${MAX_OPEN_RUNS} open runs; finish or cancel one`,
    );
  }
}

async function requirePrice(tx: Queryable, model: string): Promise<void> {
  const { rows } = await tx.query(
    'SELECT id FROM model_prices WHERE model = $1 AND effective_from <= now() LIMIT 1',
    [model],
  );
  if (rows.length === 0) {
    throw conflict(
      'judge_price_missing',
      `The judge model "${model}" has no price, so its budget could not be enforced`,
    );
  }
}

/** A repeated request is fine. A different result for an item that has one is a mistake. */
async function requireSameResults(
  tx: Queryable,
  projectId: ProjectId,
  runId: string,
  results: { itemKey: string; hash: string }[],
): Promise<void> {
  const { rows } = await tx.query<{ itemKey: string }>(
    `SELECT s.item_key AS "itemKey"
       FROM evaluation_results s
       JOIN jsonb_to_recordset($3::jsonb) AS r("itemKey" text, hash text)
         ON r."itemKey" = s.item_key
      WHERE s.project_id = $1 AND s.run_id = $2 AND s.content_hash <> decode(r.hash, 'hex')
      LIMIT 1`,
    [projectId, runId, JSON.stringify(results.map(({ itemKey, hash }) => ({ itemKey, hash })))],
  );
  const different = rows[0];
  if (different !== undefined) {
    throw conflict(
      'result_exists',
      `The run already has a different result for the item "${different.itemKey}"`,
    );
  }
}

function toRun(row: RunRow): EvaluationRun {
  const { definitions, total, succeeded, failed, counts, state, ...run } = row;
  const scorers = definitions.map((scorer) =>
    summarize(scorer, counts?.[scorer.name], { total, failed }),
  );
  const isPending = scorers.some((scorer) => scorer.pending > 0);
  return {
    ...run,
    state: {
      open: 'running' as const,
      closed: isPending ? ('scoring' as const) : ('completed' as const),
      canceled: 'canceled' as const,
    }[state],
    items: { total, succeeded, failed, missing: total - succeeded - failed },
    scorers,
  };
}

const NO_SCORES: ScoreCounts = { passed: 0, failed: 0, errors: 0, skipped: 0, pending: 0 };

/**
 * The rate is over all items, so leaving items out or failing on them can never improve it. The
 * range covers both chance and the items whose score is unknown.
 */
function summarize(
  { name, type, version }: Scorer,
  counts = NO_SCORES,
  items: { total: number; failed: number },
): ScorerSummary {
  const unknown = items.total - items.failed - counts.passed - counts.failed;
  return {
    name,
    type,
    version,
    ...counts,
    passRate: counts.passed / items.total,
    passRateRange: {
      low: wilsonInterval(counts.passed, items.total).low,
      high: wilsonInterval(counts.passed + unknown, items.total).high,
    },
  };
}
