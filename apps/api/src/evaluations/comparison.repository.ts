import { isDeepStrictEqual } from 'node:util';
import {
  type ComparedItem,
  type ComparedItemListQuery,
  type Comparison,
  type EvaluationRunDetail,
  type ScorerComparison,
} from '@llm-trace/contracts';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { ApiError } from '../common/errors.js';
import { Database } from '../database/database.js';
import { RunsRepository } from './runs.repository.js';
import { isJudge } from './scorers.js';
import { adjustForMultipleTests, exactMcNemar, pairedDifference } from './statistics.js';

const SIGNIFICANCE = 0.05;

interface PairRow {
  scorer: string;
  both: number;
  onlyBaseline: number;
  onlyRun: number;
  neither: number;
}

/** Whether the item passed: an error of the variant is a fail, no score is null. */
const passed = (side: 'run' | 'base') =>
  `(CASE WHEN ${side}_result.error IS NOT NULL THEN false ELSE ${side}_score.passed END)`;

const joinSide = (side: 'run' | 'base', runId: string) => `
  LEFT JOIN evaluation_results ${side}_result
    ON ${side}_result.project_id = $1 AND ${side}_result.run_id = ${runId}
   AND ${side}_result.item_key = i.key
  LEFT JOIN evaluation_scores ${side}_score
    ON ${side}_score.project_id = $1 AND ${side}_score.run_id = ${runId}
   AND ${side}_score.item_key = i.key AND ${side}_score.scorer = name`;

/** Every item of the dataset version with the scores of both runs, for each scorer in $6. */
const FROM_PAIRS = `
    FROM dataset_items i
   CROSS JOIN unnest($6::text[]) AS name
   ${joinSide('base', '$4')}
   ${joinSide('run', '$5')}
   WHERE i.project_id = $1 AND i.dataset_id = $2 AND i.version = $3`;

const CHANGE = `
  CASE WHEN ${passed('run')} IS NULL OR ${passed('base')} IS NULL THEN 'not_comparable'
       WHEN ${passed('run')} = ${passed('base')} THEN 'unchanged'
       WHEN ${passed('run')} THEN 'improved' ELSE 'regressed' END`;

const selectSide = (side: 'run' | 'base') => `
  jsonb_build_object(
    'status', CASE WHEN ${side}_result.item_key IS NULL THEN 'missing'
                   WHEN ${side}_result.error IS NOT NULL THEN 'failed' ELSE 'succeeded' END,
    'output', ${side}_result.output, 'error', ${side}_result.error,
    'traceId', ${side}_result.trace_id,
    'score', CASE WHEN ${side}_score.scorer IS NOT NULL THEN jsonb_build_object(
      'scorer', name, 'state', ${side}_score.state, 'value', ${side}_score.value,
      'passed', ${side}_score.passed, 'code', ${side}_score.code,
      'reason', ${side}_score.reason,
      'judgeCostUsd', trim_scale(${side}_score.judge_cost_usd)::text) END)`;

/**
 * Compares a run with a baseline item by item. Items are paired, so that an easy or a difficult item
 * counts the same on both sides.
 */
@Injectable()
export class ComparisonRepository {
  constructor(
    private readonly db: Database,
    private readonly runs: RunsRepository,
  ) {}

  async compare(projectId: ProjectId, runId: string, baselineId: string): Promise<Comparison> {
    const { run, baseline } = await this.findRuns(projectId, runId, baselineId);
    const definitions = [
      ...run.definitions,
      ...baseline.definitions.filter(({ name }) => find(run, name) === undefined),
    ];
    const problems = definitions.map(({ name }) => problemOf(run, baseline, name));
    const names = definitions.flatMap(({ name }, i) => (problems[i] === null ? [name] : []));
    const { rows } = await this.db.query<PairRow>(
      `SELECT name AS scorer,
              (count(*) FILTER (WHERE ${passed('base')} AND ${passed('run')}))::integer AS both,
              (count(*) FILTER (WHERE ${passed('base')} AND NOT ${passed('run')}))::integer
                AS "onlyBaseline",
              (count(*) FILTER (WHERE NOT ${passed('base')} AND ${passed('run')}))::integer
                AS "onlyRun",
              (count(*) FILTER (WHERE NOT ${passed('base')} AND NOT ${passed('run')}))::integer
                AS neither
         ${FROM_PAIRS}
        GROUP BY name`,
      [projectId, run.datasetId, run.datasetVersion, baselineId, runId, names],
    );
    const pairs = new Map(rows.map((row) => [row.scorer, row]));
    // Only scorers with compared items are tests, so only they count for the adjustment.
    const tested = rows.filter((row) => compared(row) > 0);
    const pValues = adjustForMultipleTests(
      tested.map((row) => exactMcNemar(row.onlyRun, row.onlyBaseline)),
    );
    const pValueOf = new Map(tested.map((row, index) => [row.scorer, pValues[index] ?? 1]));

    return {
      run: withoutDefinitions(run),
      baseline: withoutDefinitions(baseline),
      scorers: definitions.map(({ name, type }, index) => ({
        scorer: name,
        type,
        problem: problems[index] ?? null,
        ...summarize(pairs.get(name), pValueOf.get(name), run.items.total),
      })),
    };
  }

  /** Items in their order with the results of both runs for one scorer. */
  async listItems(
    projectId: ProjectId,
    runId: string,
    { baseline: baselineId, scorer, change, cursor }: ComparedItemListQuery,
    limit: number,
  ): Promise<ComparedItem[]> {
    const { run, baseline } = await this.findRuns(projectId, runId, baselineId);
    if (find(run, scorer) === undefined && find(baseline, scorer) === undefined) {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'unknown_scorer', 'Neither run has this scorer');
    }
    const isComparable = problemOf(run, baseline, scorer) === null;
    const { rows } = await this.db.query<ComparedItem>(
      `SELECT * FROM (
         SELECT i.key AS "itemKey", i.position, i.input, i.expected,
                CASE WHEN $7 THEN ${CHANGE} ELSE 'not_comparable' END AS change,
                ${selectSide('run')} AS run, ${selectSide('base')} AS baseline
           ${FROM_PAIRS} AND i.position > $8
       ) compared
        WHERE $9::text IS NULL OR change = $9
        ORDER BY position
        LIMIT $10`,
      [
        projectId,
        run.datasetId,
        run.datasetVersion,
        baselineId,
        runId,
        [scorer],
        isComparable,
        cursor ?? -1,
        change,
        limit,
      ],
    );
    return rows;
  }

  private async findRuns(projectId: ProjectId, runId: string, baselineId: string) {
    const run = await this.runs.get(projectId, runId);
    const baseline = await this.runs.get(projectId, baselineId);
    if (run.datasetId !== baseline.datasetId || run.datasetVersion !== baseline.datasetVersion) {
      throw new ApiError(
        HttpStatus.CONFLICT,
        'different_dataset_version',
        'Only runs on the same dataset version can be compared',
      );
    }
    return { run, baseline };
  }
}

const find = (run: EvaluationRunDetail, scorer: string) =>
  run.definitions.find(({ name }) => name === scorer);

/** Scores are comparable only if they were made in the same way. */
function problemOf(
  run: EvaluationRunDetail,
  baseline: EvaluationRunDetail,
  scorer: string,
): ScorerComparison['problem'] {
  const now = find(run, scorer);
  const before = find(baseline, scorer);
  if (before === undefined) return 'only_in_run';
  if (now === undefined) return 'only_in_baseline';
  if (!isDeepStrictEqual(now, before)) return 'different_definition';
  const isSameJudge =
    run.judge?.provider === baseline.judge?.provider && run.judge?.model === baseline.judge?.model;
  return isJudge(now) && !isSameJudge ? 'different_judge' : null;
}

const compared = (row: PairRow) => row.both + row.neither + row.onlyRun + row.onlyBaseline;

function summarize(
  row: PairRow | undefined,
  pValue: number | undefined,
  total: number,
): Omit<ScorerComparison, 'scorer' | 'type' | 'problem'> {
  if (row === undefined || pValue === undefined) {
    return {
      improved: 0,
      regressed: 0,
      unchanged: 0,
      notComparable: total,
      baselinePassed: 0,
      passed: 0,
      difference: null,
      pValue: null,
      verdict: 'not_comparable',
    };
  }
  const { both, neither, onlyRun: improved, onlyBaseline: regressed } = row;
  const direction = improved > regressed ? 'improved' : 'regressed';
  return {
    improved,
    regressed,
    unchanged: both + neither,
    notComparable: total - compared(row),
    baselinePassed: both + regressed,
    passed: both + improved,
    difference: pairedDifference(row),
    pValue,
    verdict: pValue < SIGNIFICANCE ? direction : 'no_clear_difference',
  };
}

function withoutDefinitions(run: EvaluationRunDetail): Comparison['run'] {
  const summary: Omit<EvaluationRunDetail, 'definitions'> & { definitions?: unknown } = { ...run };
  delete summary.definitions;
  return summary;
}
