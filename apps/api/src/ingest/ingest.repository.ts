import { Injectable } from '@nestjs/common';
import { type ProjectId } from '../auth/principal.js';
import { Database } from '../database/database.js';
import { type IngestBatch } from './ingest.schemas.js';
import { mergeBatch } from './merge-batch.js';

/*
 * Both upserts are idempotent and independent of delivery order: a row only changes when a higher
 * version arrives. Rows are written in key order, traces before spans, so that workers handling
 * overlapping batches take locks in the same order and cannot deadlock.
 */

const UPSERT_TRACES = `
  INSERT INTO traces AS t
    (project_id, id, version, name, environment, user_id, session_id, metadata,
     started_at, ended_at)
  SELECT $1, r.id, r.version, r.name, r.environment, r."userId", r."sessionId", r.metadata,
         r."startedAt", r."endedAt"
    FROM jsonb_to_recordset($2::jsonb) AS r(
      id text, version integer, name text, environment text, "userId" text, "sessionId" text,
      metadata jsonb, "startedAt" timestamptz, "endedAt" timestamptz)
   ORDER BY r.id COLLATE "C"
  ON CONFLICT (project_id, id) DO UPDATE SET
    version = excluded.version,
    name = excluded.name,
    environment = excluded.environment,
    user_id = excluded.user_id,
    session_id = excluded.session_id,
    metadata = excluded.metadata,
    started_at = excluded.started_at,
    ended_at = excluded.ended_at,
    updated_at = now()
  WHERE excluded.version > t.version
     -- Two placeholders: keep the earlier start time.
     OR (excluded.version = 0 AND t.version = 0 AND excluded.started_at < t.started_at)`;

/*
 * The cost uses the price in effect when the span started. A missing price or token count makes
 * the whole expression NULL, so an unknown cost is stored as unknown and never as zero.
 */
const UPSERT_SPANS = `
  INSERT INTO spans AS s
    (project_id, trace_id, id, version, parent_span_id, type, name, status, status_message,
     started_at, ended_at, model, input_tokens, output_tokens, input, output, metadata,
     cost_usd, price_id)
  SELECT $1, r."traceId", r.id, r.version, r."parentSpanId", r.type, r.name, r.status,
         r."statusMessage", r."startedAt", r."endedAt", r.model, r."inputTokens",
         r."outputTokens", r.input, r.output, r.metadata,
         (r."inputTokens" * price.input_usd_per_million
           + r."outputTokens" * price.output_usd_per_million) / 1000000,
         price.id
    FROM jsonb_to_recordset($2::jsonb) AS r(
      "traceId" text, id text, version integer, "parentSpanId" text, type text, name text,
      status text, "statusMessage" text, "startedAt" timestamptz, "endedAt" timestamptz,
      model text, "inputTokens" integer, "outputTokens" integer, input jsonb, output jsonb,
      metadata jsonb)
    LEFT JOIN LATERAL (
      SELECT p.id, p.input_usd_per_million, p.output_usd_per_million
        FROM model_prices p
       WHERE p.model = r.model COLLATE "C"
         AND p.effective_from <= r."startedAt"
         AND r."inputTokens" IS NOT NULL
         AND r."outputTokens" IS NOT NULL
       ORDER BY p.effective_from DESC
       LIMIT 1
    ) price ON true
   ORDER BY r."traceId" COLLATE "C", r.id COLLATE "C"
  ON CONFLICT (project_id, trace_id, id) DO UPDATE SET
    version = excluded.version,
    parent_span_id = excluded.parent_span_id,
    type = excluded.type,
    name = excluded.name,
    status = excluded.status,
    status_message = excluded.status_message,
    started_at = excluded.started_at,
    ended_at = excluded.ended_at,
    model = excluded.model,
    input_tokens = excluded.input_tokens,
    output_tokens = excluded.output_tokens,
    input = excluded.input,
    output = excluded.output,
    metadata = excluded.metadata,
    cost_usd = excluded.cost_usd,
    price_id = excluded.price_id,
    updated_at = now()
  WHERE excluded.version > s.version`;

@Injectable()
export class IngestRepository {
  constructor(private readonly db: Database) {}

  /** Stores a whole batch with two statements in one transaction, whatever its size. */
  async save(projectId: ProjectId, batch: IngestBatch): Promise<void> {
    const { traces, spans } = mergeBatch(batch);
    await this.db.transaction(async (tx) => {
      await tx.query(UPSERT_TRACES, [projectId, JSON.stringify(traces)]);
      if (spans.length > 0) {
        await tx.query(UPSERT_SPANS, [projectId, JSON.stringify(spans)]);
      }
    });
  }
}
