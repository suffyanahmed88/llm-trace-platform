import {
  type SpanDetail,
  type SpanSummary,
  type TraceDetail,
  type TraceListQuery,
  type TraceSummary,
} from '@llm-trace/contracts';
import { Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { type Position } from '../common/pagination.js';
import { Database } from '../database/database.js';

/** Token sums are cast because pg returns bigint as a string; a double is exact up to 2^53. */
const TRACE_COLUMNS = `
  t.id, t.name, t.environment, t.user_id AS "userId", t.session_id AS "sessionId",
  t.started_at AS "startedAt", t.ended_at AS "endedAt", totals.*`;

/** Totals are calculated on read, so they cannot drift from the spans. */
const TOTALS = `
  LATERAL (
    SELECT count(*)::integer AS "spanCount",
           (count(*) FILTER (WHERE s.status = 'error'))::integer AS "errorCount",
           coalesce(sum(s.input_tokens), 0)::double precision AS "inputTokens",
           coalesce(sum(s.output_tokens), 0)::double precision AS "outputTokens",
           trim_scale(sum(s.cost_usd)) AS "costUsd",
           (count(*) FILTER (WHERE s.type = 'llm' AND s.cost_usd IS NULL))::integer
             AS "unpricedSpans"
      FROM spans s
     WHERE s.project_id = t.project_id AND s.trace_id = t.id
  ) totals`;

const SPAN_COLUMNS = `
  id, parent_span_id AS "parentSpanId", type, name, status, status_message AS "statusMessage",
  started_at AS "startedAt", ended_at AS "endedAt", duration_ms AS "durationMs", model,
  input_tokens AS "inputTokens", output_tokens AS "outputTokens",
  trim_scale(cost_usd) AS "costUsd"`;

@Injectable()
export class TracesRepository {
  constructor(private readonly db: Database) {}

  /**
   * Unused filters are passed as NULL. Postgres plans each call with its actual values, so it
   * removes those conditions and can still use the indexes.
   */
  async list(
    projectId: ProjectId,
    query: Omit<TraceListQuery, 'cursor'>,
    after?: Position,
  ): Promise<TraceSummary[]> {
    const { rows } = await this.db.query<TraceSummary>(
      `SELECT ${TRACE_COLUMNS}
         FROM (
           SELECT *
             FROM traces
            WHERE project_id = $1
              AND ($2::timestamptz IS NULL OR started_at >= $2)
              AND ($3::timestamptz IS NULL OR started_at < $3)
              AND ($4::text IS NULL OR environment = $4)
              AND ($5::text IS NULL OR user_id = $5)
              AND ($6::text IS NULL OR session_id = $6)
              AND ($7::text IS NULL OR ($7 = 'error') = EXISTS (
                    SELECT FROM spans s
                     WHERE s.project_id = $1 AND s.trace_id = traces.id AND s.status = 'error'))
              AND ($8::text IS NULL OR EXISTS (
                    SELECT FROM spans s
                     WHERE s.project_id = $1 AND s.trace_id = traces.id AND s.model = $8))
              AND ($9::timestamptz IS NULL OR (started_at, id) < ($9, $10))
            ORDER BY started_at DESC, id DESC
            LIMIT $11
         ) t
        CROSS JOIN ${TOTALS}
        ORDER BY t.started_at DESC, t.id DESC`,
      [
        projectId,
        query.from,
        query.to,
        query.environment,
        query.userId,
        query.sessionId,
        query.status,
        query.model,
        after?.at,
        after?.id,
        query.limit,
      ],
    );
    return rows;
  }

  async find(
    projectId: ProjectId,
    traceId: string,
  ): Promise<Omit<TraceDetail, 'spans' | 'spansTruncated'> | undefined> {
    const { rows } = await this.db.query<TraceDetail>(
      `SELECT ${TRACE_COLUMNS}, t.metadata
         FROM traces t
        CROSS JOIN ${TOTALS}
        WHERE t.project_id = $1 AND t.id = $2`,
      [projectId, traceId],
    );
    return rows[0];
  }

  /** The earliest spans of a trace, without their payloads. */
  async listSpans(projectId: ProjectId, traceId: string, limit: number): Promise<SpanSummary[]> {
    const { rows } = await this.db.query<SpanSummary>(
      `SELECT ${SPAN_COLUMNS}
         FROM spans
        WHERE project_id = $1 AND trace_id = $2
        ORDER BY started_at, id
        LIMIT $3`,
      [projectId, traceId, limit],
    );
    return rows;
  }

  async findSpan(
    projectId: ProjectId,
    traceId: string,
    spanId: string,
  ): Promise<SpanDetail | undefined> {
    const { rows } = await this.db.query<SpanDetail>(
      `SELECT ${SPAN_COLUMNS}, input, output, metadata
         FROM spans
        WHERE project_id = $1 AND trace_id = $2 AND id = $3`,
      [projectId, traceId, spanId],
    );
    return rows[0];
  }
}
