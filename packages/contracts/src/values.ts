import { z } from 'zod';

/** Postgres text and jsonb cannot hold U+0000, and jsonb also rejects unpaired surrogates. */
export const isStorableText = (value: string): boolean =>
  !value.includes('\u0000') && value.isWellFormed();

export const UNSTORABLE_TEXT = 'must not contain null characters or unpaired surrogates';

/** Non-empty text with a length limit. */
export const text = (maxLength: number) =>
  z.string().min(1).max(maxLength).refine(isStorableText, UNSTORABLE_TEXT);

const MIN_TIME = Date.UTC(2000, 0, 1);
const MAX_TIME = Date.UTC(2100, 0, 1);

/** An ISO 8601 timestamp with an offset, normalised to UTC with millisecond precision. */
export const timestampInput = z.iso
  .datetime({ offset: true })
  .refine((value) => {
    const time = Date.parse(value);
    return time >= MIN_TIME && time < MAX_TIME;
  }, 'must be between the years 2000 and 2100')
  .transform((value) => new Date(value).toISOString());

export const timestampOutput = z.iso.datetime();

/** Money is exchanged as decimal strings, never as floating point. */
export const usdAmount = z
  .string()
  .regex(/^\d{1,6}(\.\d{1,10})?$/, 'must be a decimal string with at most 10 decimal places');

/** IDs of traces and spans. Accepts UUIDs, OpenTelemetry hex IDs, ULIDs and similar. */
export const clientId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be 1-64 letters, digits, hyphens or underscores');
