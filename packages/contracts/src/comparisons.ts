import { z } from 'zod';
import { evaluationRunSchema, evaluationScoreSchema } from './evaluations.js';
import { numberPageQueryShape } from './pagination.js';
import { clientId } from './values.js';

export const CHANGES = ['improved', 'regressed', 'unchanged', 'not_comparable'] as const;

export const comparisonQuerySchema = z.strictObject({
  baseline: clientId.describe('The run to compare with. It must use the same dataset version.'),
});

export const comparedItemListQuerySchema = z.strictObject({
  ...numberPageQueryShape,
  ...comparisonQuerySchema.shape,
  scorer: clientId,
  change: z.enum(CHANGES).optional(),
  // Low maximum: every row carries up to four payloads of 64 KiB.
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

const count = z.int();

export const scorerComparisonSchema = z.object({
  scorer: z.string(),
  type: z.string(),
  problem: z
    .enum(['only_in_run', 'only_in_baseline', 'different_definition', 'different_judge'])
    .nullable()
    .describe('Why the scores cannot be compared at all. Then every item is not comparable.'),
  improved: count.describe('Passed now, but not in the baseline'),
  regressed: count.describe('Passed in the baseline, but not now'),
  unchanged: count,
  notComparable: count.describe('At least one of the runs has no score for the item'),
  baselinePassed: count.describe('Of the compared items'),
  passed: count.describe('Of the compared items'),
  difference: z
    .object({
      passRate: z.number().describe('Pass rate minus that of the baseline, over compared items'),
      low: z.number(),
      high: z.number(),
    })
    .nullable()
    .describe('With a 95% interval for paired proportions (Newcombe 1998, method 10)'),
  pValue: z
    .number()
    .nullable()
    .describe('Exact two-sided McNemar test, adjusted for the number of scorers (Holm)'),
  verdict: z
    .enum(['improved', 'regressed', 'no_clear_difference', 'not_comparable'])
    .describe('improved or regressed only if the p-value is below 0.05'),
});

export const comparisonSchema = z.object({
  run: evaluationRunSchema,
  baseline: evaluationRunSchema,
  scorers: z.array(scorerComparisonSchema),
});

const side = z.object({
  status: z.enum(['succeeded', 'failed', 'missing']),
  output: z.unknown(),
  error: z.string().nullable(),
  traceId: z.string().nullable(),
  score: evaluationScoreSchema.nullable(),
});

export const comparedItemSchema = z.object({
  itemKey: z.string(),
  position: z.int(),
  input: z.unknown(),
  expected: z.unknown(),
  change: z.enum(CHANGES),
  run: side,
  baseline: side,
});

export type Change = (typeof CHANGES)[number];
export type ComparisonQuery = z.infer<typeof comparisonQuerySchema>;
export type ComparedItemListQuery = z.infer<typeof comparedItemListQuerySchema>;
export type ScorerComparison = z.infer<typeof scorerComparisonSchema>;
export type Comparison = z.infer<typeof comparisonSchema>;
export type ComparedItem = z.infer<typeof comparedItemSchema>;
