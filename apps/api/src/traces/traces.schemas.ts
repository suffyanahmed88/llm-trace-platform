import { z } from 'zod';
import { pageQueryShape } from '../common/pagination.js';
import { text, timestampInput, timestampOutput } from '../common/validation.js';
import { clientId } from '../ingest/ingest.schemas.js';

export const traceListQuerySchema = z.strictObject({
  ...pageQueryShape,
  from: timestampInput.optional().describe('Earliest start time, inclusive'),
  to: timestampInput.optional().describe('Latest start time, exclusive'),
  status: z.enum(['ok', 'error']).optional().describe('error: at least one span failed'),
  model: text(200).optional().describe('At least one span used this model'),
  environment: text(100).optional(),
  userId: text(200).optional(),
  sessionId: text(200).optional(),
});

export const traceParamsSchema = z.strictObject({ traceId: clientId });
export const spanParamsSchema = z.strictObject({ traceId: clientId, spanId: clientId });

const usd = z.string().describe('Decimal string in US dollars');

export const usageShape = {
  inputTokens: z.int(),
  outputTokens: z.int(),
  costUsd: usd.nullable().describe('Sum of the known costs; null if no cost is known'),
  unpricedSpans: z.int().describe('LLM spans with an unknown cost, which costUsd leaves out'),
};

export const traceSummarySchema = z.object({
  id: z.string(),
  name: z.string().nullable().describe('null until the trace itself has arrived'),
  environment: z.string().nullable(),
  userId: z.string().nullable(),
  sessionId: z.string().nullable(),
  startedAt: timestampOutput,
  endedAt: timestampOutput.nullable(),
  spanCount: z.int(),
  errorCount: z.int(),
  ...usageShape,
});

const spanSummarySchema = z.object({
  id: z.string(),
  parentSpanId: z.string().nullable(),
  type: z.enum(['llm', 'tool', 'retrieval', 'generic']),
  name: z.string(),
  status: z.enum(['ok', 'error']),
  statusMessage: z.string().nullable(),
  startedAt: timestampOutput,
  endedAt: timestampOutput.nullable(),
  durationMs: z.number().nullable(),
  model: z.string().nullable(),
  inputTokens: z.int().nullable(),
  outputTokens: z.int().nullable(),
  costUsd: usd.nullable().describe('null if the model has no price or a token count is missing'),
});

export const spanNodeSchema = spanSummarySchema.extend({
  get children() {
    return z.array(spanNodeSchema);
  },
});

export const traceDetailSchema = traceSummarySchema.extend({
  metadata: z.unknown(),
  spansTruncated: z.boolean().describe('True if the trace has more spans than are returned'),
  spans: z
    .array(spanNodeSchema)
    .describe('Root spans. A span whose parent has not arrived is listed here too.'),
});

export const spanDetailSchema = spanSummarySchema.extend({
  input: z.unknown(),
  output: z.unknown(),
  metadata: z.unknown(),
});

export type TraceListQuery = z.infer<typeof traceListQuerySchema>;
export type TraceSummary = z.infer<typeof traceSummarySchema>;
export type TraceDetail = z.infer<typeof traceDetailSchema>;
export type SpanSummary = z.infer<typeof spanSummarySchema>;
export type SpanDetail = z.infer<typeof spanDetailSchema>;
