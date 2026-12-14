import { z } from 'zod';
import { text, timestampInput, timestampOutput } from '../common/validation.js';

/** Money is exchanged as decimal strings and calculated in Postgres, never as floating point. */
const usdPerMillion = z
  .string()
  .regex(/^\d{1,8}(\.\d{1,6})?$/, 'must be a decimal string with at most 6 decimal places');

export const createPriceSchema = z.strictObject({
  model: text(200),
  inputUsdPerMillion: usdPerMillion,
  outputUsdPerMillion: usdPerMillion,
  effectiveFrom: timestampInput,
});

export const priceSchema = z.object({
  id: z.uuid(),
  model: z.string(),
  inputUsdPerMillion: z.string(),
  outputUsdPerMillion: z.string(),
  effectiveFrom: timestampOutput,
  createdAt: timestampOutput,
});

export type CreatePrice = z.infer<typeof createPriceSchema>;
export type Price = z.infer<typeof priceSchema>;
