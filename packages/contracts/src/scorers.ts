import { z } from 'zod';
import { jsonSchemaInput } from './json-schema.js';
import { clientId, text, usdAmount } from './values.js';

const common = { name: clientId.describe('Identifies the scorer within a run') };
const ignoreCase = z.boolean().default(false);
const tolerance = z.number().min(0).default(0);

export const JUDGE_SCALE = { min: 1, max: 5 } as const;

const scorerInputs = {
  exact_match: z.strictObject({
    ...common,
    type: z.literal('exact_match'),
    ignoreCase,
    trim: z.boolean().default(false).describe('Ignore surrounding white space'),
  }),
  contains: z.strictObject({
    ...common,
    type: z.literal('contains'),
    text: text(2_000).optional().describe('Defaults to the expected output of the item'),
    ignoreCase,
  }),
  regex: z.strictObject({
    ...common,
    type: z.literal('regex'),
    pattern: text(500).describe('RE2 syntax: no backreferences or lookaround'),
    ignoreCase,
  }),
  json: z.strictObject({
    ...common,
    type: z.literal('json'),
    schema: jsonSchemaInput.optional().describe('Without it, any valid JSON passes'),
  }),
  numeric: z.strictObject({
    ...common,
    type: z.literal('numeric'),
    absoluteTolerance: tolerance,
    relativeTolerance: tolerance.describe('Share of the expected value, for example 0.01'),
  }),
  latency: z.strictObject({
    ...common,
    type: z.literal('latency'),
    maxMs: z.number().positive().describe('For the whole trace of the item'),
  }),
  cost: z.strictObject({
    ...common,
    type: z.literal('cost'),
    maxUsd: usdAmount.describe('For the whole trace of the item'),
  }),
  llm_judge: z.strictObject({
    ...common,
    type: z.literal('llm_judge'),
    rubric: text(4_000).describe('What a good answer looks like'),
    passAt: z
      .int()
      .min(JUDGE_SCALE.min)
      .max(JUDGE_SCALE.max)
      .default(4)
      .describe('Lowest score from 1 to 5 that passes'),
  }),
};

export const scorerInputSchema = z.discriminatedUnion('type', [
  scorerInputs.exact_match,
  scorerInputs.contains,
  scorerInputs.regex,
  scorerInputs.json,
  scorerInputs.numeric,
  scorerInputs.latency,
  scorerInputs.cost,
  scorerInputs.llm_judge,
]);

/**
 * The current version of each scorer. Increase it with every change that can alter a score. A run
 * records the versions it was scored with, so that its scores can still be explained later.
 */
export const SCORER_VERSIONS = {
  exact_match: 1,
  contains: 1,
  regex: 1,
  json: 1,
  numeric: 1,
  latency: 1,
  cost: 1,
  llm_judge: 1,
} as const satisfies Record<ScorerInput['type'], number>;

export type ScorerInput = z.infer<typeof scorerInputSchema>;
export type ScorerType = ScorerInput['type'];
/** A scorer as it is stored with a run. */
export type Scorer = ScorerInput & { version: number };
export type ScorerOf<Type extends ScorerType> = Extract<Scorer, { type: Type }>;
