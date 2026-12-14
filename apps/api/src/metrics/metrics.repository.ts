import { Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { Database } from '../database/database.js';
import { type LlmMetricsQuery, type LlmStats } from './metrics.schemas.js';

/** `bucketStart` is null on the rows that cover the whole range. */
export type LlmStatsRow = LlmStats & { bucketStart: string | null };

/**
 * One scan produces both the series and the totals. The totals cannot be derived from the series
 * because percentiles do not add up.
 */
const LLM_STATS = `
  SELECT bucket AS "bucketStart",
         model,
         count(*)::integer AS calls,
         (count(*) FILTER (WHERE status = 'error'))::integer AS errors,
         (count(*) FILTER (WHERE status = 'error'))::double precision / count(*) AS "errorRate",
         coalesce(sum(input_tokens), 0)::double precision AS "inputTokens",
         coalesce(sum(output_tokens), 0)::double precision AS "outputTokens",
         trim_scale(sum(cost_usd)) AS "costUsd",
         (count(*) FILTER (WHERE cost_usd IS NULL))::integer AS "unpricedSpans",
         CASE WHEN count(duration_ms) > 0 THEN json_build_object(
           'p50', percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms),
           'p95', percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)
         ) END AS "latencyMs"
    FROM (
      SELECT date_bin(('1 ' || $4)::interval, started_at, 'epoch') AS bucket,
             model, status, input_tokens, output_tokens, cost_usd, duration_ms
        FROM spans
       WHERE project_id = $1
         AND type = 'llm'
         AND started_at >= $2
         AND started_at < $3
         AND ($5::text IS NULL OR model = $5)
    ) calls
   GROUP BY GROUPING SETS ((bucket, model), (model))
   ORDER BY bucket NULLS FIRST, model
   LIMIT $6`;

@Injectable()
export class MetricsRepository {
  constructor(private readonly db: Database) {}

  async llmStats(
    projectId: ProjectId,
    query: LlmMetricsQuery,
    limit: number,
  ): Promise<LlmStatsRow[]> {
    const { rows } = await this.db.query<LlmStatsRow>(LLM_STATS, [
      projectId,
      query.from,
      query.to,
      query.bucket,
      query.model,
      limit,
    ]);
    return rows;
  }
}
