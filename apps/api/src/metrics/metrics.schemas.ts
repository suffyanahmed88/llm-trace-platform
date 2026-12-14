import { z } from 'zod';
import { text, timestampInput, timestampOutput } from '../common/validation.js';
import { usageShape } from '../traces/traces.schemas.js';

const BUCKET_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 } as const;
const MAX_BUCKETS = 1_000;

export const llmMetricsQuerySchema = z
  .strictObject({
    from: timestampInput.describe('Earliest span start, inclusive'),
    to: timestampInput.describe('Latest span start, exclusive'),
    bucket: z.enum(['minute', 'hour', 'day']).default('hour').describe('Aligned to UTC'),
    model: text(200).optional(),
  })
  .refine(({ from, to }) => from < to, { path: ['to'], error: 'must be after from' })
  .refine(
    ({ from, to, bucket }) => Date.parse(to) - Date.parse(from) <= MAX_BUCKETS * BUCKET_MS[bucket],
    {
      path: ['bucket'],
      error: `the range must span at most ${MAX_BUCKETS} buckets; use a larger bucket`,
    },
  );

const statsShape = {
  model: z.string().nullable().describe('null for LLM spans that named no model'),
  calls: z.int(),
  errors: z.int(),
  errorRate: z.number(),
  ...usageShape,
  latencyMs: z
    .object({ p50: z.number(), p95: z.number() })
    .nullable()
    .describe('Over finished calls; null if there are none'),
};

const bucketSchema = z.object({ bucketStart: timestampOutput, ...statsShape });

export const llmMetricsSchema = z.object({
  totals: z
    .array(z.object(statsShape))
    .describe('Per model over the whole range. Percentiles of buckets cannot be averaged.'),
  series: z.array(bucketSchema).describe('Per bucket and model. Empty buckets are omitted.'),
});

export type LlmMetricsQuery = z.infer<typeof llmMetricsQuerySchema>;
export type LlmMetrics = z.infer<typeof llmMetricsSchema>;
export type LlmStats = LlmMetrics['totals'][number];
