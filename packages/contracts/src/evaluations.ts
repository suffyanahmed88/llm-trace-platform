import { z } from 'zod';
import { MAX_ITEM_BYTES } from './datasets.js';
import { jsonBytes, jsonValue } from './json.js';
import { numberPageQueryShape, pageQueryShape } from './pagination.js';
import { type Scorer, scorerInputSchema } from './scorers.js';
import { clientId, text, timestampOutput, usdAmount } from './values.js';

export const MAX_SCORERS = 10;
export const MAX_RESULTS_PER_REQUEST = 100;

/** Reports the second use of a name at its position in the list. */
const uniqueBy =
  <Key extends string>(key: Key) =>
  (items: Record<Key, string>[], ctx: z.RefinementCtx): void => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      if (seen.has(item[key])) {
        ctx.addIssue({ code: 'custom', path: [index, key], message: 'is used twice' });
      }
      seen.add(item[key]);
    });
  };

export const evaluationRunInputSchema = z
  .strictObject({
    datasetId: clientId,
    datasetVersion: z.int().min(1).max(1_000_000),
    variant: z
      .strictObject({
        name: text(200),
        model: text(200).optional(),
        promptVersion: text(200).optional(),
      })
      .describe('What is being evaluated, for example a prompt or a model'),
    scorers: z.array(scorerInputSchema).min(1).max(MAX_SCORERS).superRefine(uniqueBy('name')),
    judgeBudgetUsd: usdAmount
      .optional()
      .describe('Required with an llm_judge scorer. The judge stops before it would spend more.'),
  })
  .refine(
    ({ scorers, judgeBudgetUsd }) =>
      scorers.some(({ type }) => type === 'llm_judge') === (judgeBudgetUsd !== undefined),
    { path: ['judgeBudgetUsd'], error: 'must be set if, and only if, a scorer is an llm_judge' },
  );

const evaluationResultInputSchema = z
  .strictObject({
    itemKey: clientId,
    output: jsonValue.optional().describe('What the variant produced'),
    error: text(2_000).optional().describe('Why the variant produced no output'),
    traceId: clientId.optional().describe('Latency and cost scorers need it'),
    spanCount: z
      .int()
      .min(0)
      .max(100_000)
      .optional()
      .describe('Spans of the trace. Latency and cost scorers wait until all of them are stored.'),
  })
  .refine(({ output, error }) => (output === undefined) !== (error === undefined), {
    error: 'must have either an output or an error',
  })
  .refine(
    (result) => jsonBytes(result) <= MAX_ITEM_BYTES,
    `must be at most ${MAX_ITEM_BYTES} bytes`,
  );

export const evaluationResultsInputSchema = z.strictObject({
  results: z
    .array(evaluationResultInputSchema)
    .min(1)
    .max(MAX_RESULTS_PER_REQUEST)
    .superRefine(uniqueBy('itemKey')),
});

export const evaluationRunParamsSchema = z.strictObject({ runId: clientId });

export const evaluationRunListQuerySchema = z.strictObject({
  ...pageQueryShape,
  datasetId: clientId.optional(),
});

export const evaluationResultListQuerySchema = z.strictObject({
  ...numberPageQueryShape,
  // Low maximum: every row carries up to three payloads of 64 KiB.
  limit: z.coerce.number().int().min(1).max(50).default(25),
  only: z
    .enum(['problems'])
    .optional()
    .describe('problems: items that are missing, failed, or did not pass every scorer'),
});

const count = z.int();
const usd = z.string().describe('Decimal string in US dollars');

export const scorerSummarySchema = z.object({
  name: z.string(),
  type: z.string(),
  version: z.int(),
  passed: count,
  failed: count.describe('Scored and not passed'),
  errors: count.describe('The scorer could not decide. Never counted as a score.'),
  skipped: count.describe('Not scored because of a cancellation or the judge budget'),
  pending: count,
  passRate: z
    .number()
    .describe('Passed items divided by all items of the dataset, including those without a score'),
  passRateRange: z
    .object({ low: z.number(), high: z.number() })
    .describe(
      '95% Wilson interval. Its upper end assumes that every item without a score would pass.',
    ),
});

export const evaluationRunSchema = z.object({
  id: z.string(),
  datasetId: z.string(),
  datasetVersion: z.int(),
  variant: z.object({
    name: z.string(),
    model: z.string().nullable(),
    promptVersion: z.string().nullable(),
  }),
  state: z
    .enum(['running', 'scoring', 'completed', 'canceled'])
    .describe('running: accepts results. scoring: finished, but scores are still pending.'),
  items: z.object({
    total: count,
    succeeded: count,
    failed: count.describe('The variant reported an error. Counts as not passed.'),
    missing: count.describe('No result was submitted'),
  }),
  scorers: z.array(scorerSummarySchema),
  judge: z
    .object({
      provider: z.string().describe('fake: a word comparison, not a language model'),
      model: z.string(),
      budgetUsd: usd,
      costUsd: usd.describe('Calculated from the token counts that the provider reported'),
      reservedUsd: usd.describe('Set aside for calls that are running or ended without an answer'),
    })
    .nullable(),
  createdAt: timestampOutput,
  finishedAt: timestampOutput.nullable(),
});

export const evaluationRunDetailSchema = evaluationRunSchema.extend({
  definitions: z
    .array(z.looseObject({ name: z.string(), type: z.string(), version: z.int() }))
    .describe('The scorers with their settings and versions'),
});

export const resultsAcceptedSchema = z.object({
  accepted: count,
  duplicates: count.describe('Identical results that were already stored'),
});

export const evaluationScoreSchema = z.object({
  scorer: z.string(),
  state: z.enum(['pending', 'scored', 'error', 'skipped']),
  value: z.number().nullable().describe('From 0 to 1'),
  passed: z.boolean().nullable(),
  code: z.string().nullable().describe('Why there is no score'),
  reason: z.string().nullable(),
  judgeCostUsd: usd.nullable(),
});

export const evaluationResultSchema = z.object({
  itemKey: z.string(),
  position: z.int(),
  input: z.unknown(),
  expected: z.unknown(),
  status: z.enum(['succeeded', 'failed', 'missing']),
  output: z.unknown(),
  error: z.string().nullable(),
  traceId: z.string().nullable(),
  scores: z.array(evaluationScoreSchema),
});

export type EvaluationRunInput = z.infer<typeof evaluationRunInputSchema>;
export type EvaluationResultsInput = z.infer<typeof evaluationResultsInputSchema>;
export type EvaluationRunListQuery = z.infer<typeof evaluationRunListQuerySchema>;
export type EvaluationResultListQuery = z.infer<typeof evaluationResultListQuerySchema>;
export type ScorerSummary = z.infer<typeof scorerSummarySchema>;
export type EvaluationRun = z.infer<typeof evaluationRunSchema>;
export type EvaluationRunDetail = EvaluationRun & { definitions: Scorer[] };
export type ResultsAccepted = z.infer<typeof resultsAcceptedSchema>;
export type EvaluationScore = z.infer<typeof evaluationScoreSchema>;
export type EvaluationResult = z.infer<typeof evaluationResultSchema>;
