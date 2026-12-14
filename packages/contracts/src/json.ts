import { z } from 'zod';
import { isStorableText, UNSTORABLE_TEXT } from './values.js';

const MAX_JSON_DEPTH = 64;

/** Explains why a JSON value cannot be stored as jsonb. Iterative, so deep input is harmless. */
export function jsonProblem(root: unknown): string | undefined {
  const pending: [value: unknown, depth: number][] = [[root, 1]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [value, depth] = next;
    if (typeof value === 'string' && !isStorableText(value)) return UNSTORABLE_TEXT;
    if (typeof value !== 'object' || value === null) continue;
    if (depth > MAX_JSON_DEPTH) return `must not be nested more than ${MAX_JSON_DEPTH} levels deep`;
    for (const [key, child] of Object.entries(value)) {
      if (!isStorableText(key)) return UNSTORABLE_TEXT;
      pending.push([child, depth + 1]);
    }
  }
  return undefined;
}

const checkJson = (value: unknown, ctx: z.RefinementCtx): void => {
  const message = jsonProblem(value);
  if (message !== undefined) ctx.addIssue({ code: 'custom', message });
};

/** Any JSON value that Postgres can store. */
export const jsonValue = z.unknown().superRefine(checkJson);
export const metadata = z.record(z.string(), z.unknown()).superRefine(checkJson);

/** Size of a value as UTF-8 JSON. */
export const jsonBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;
