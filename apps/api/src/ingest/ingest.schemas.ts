import { z } from 'zod';
import { isStorableText, text, timestampInput, UNSTORABLE_TEXT } from '../common/validation.js';

export const MAX_BATCH_ITEMS = 500;
const MAX_JSON_DEPTH = 64;
const MAX_INT = 2 ** 31 - 1;

/** Accepts UUIDs, OpenTelemetry hex IDs, ULIDs and similar. */
export const clientId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be 1-64 letters, digits, hyphens or underscores');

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

const jsonValue = z.unknown().superRefine(checkJson);
const metadata = z.record(z.string(), z.unknown()).superRefine(checkJson);

const version = z
  .int()
  .min(1)
  .max(MAX_INT)
  .default(1)
  .describe(
    'Increase it when sending the same ID again with changed content. The highest version wins; ' +
      'equal or lower versions are ignored, so redelivery and reordering are safe.',
  );

const endsAfterStart = (item: { startedAt: string; endedAt?: string | undefined }): boolean =>
  item.endedAt === undefined || item.endedAt >= item.startedAt;

const END_BEFORE_START = { path: ['endedAt'], error: 'must not be before startedAt' };

const traceInput = z
  .strictObject({
    id: clientId,
    version,
    name: text(200).optional(),
    environment: text(100).optional(),
    userId: text(200).optional(),
    sessionId: text(200).optional(),
    metadata: metadata.optional(),
    startedAt: timestampInput,
    endedAt: timestampInput.optional(),
  })
  .refine(endsAfterStart, END_BEFORE_START);

const spanShape = {
  id: clientId,
  traceId: clientId,
  parentSpanId: clientId.optional(),
  version,
  name: text(200),
  status: z.enum(['ok', 'error']).default('ok'),
  statusMessage: text(2000).optional(),
  startedAt: timestampInput,
  endedAt: timestampInput.optional(),
  input: jsonValue.optional(),
  output: jsonValue.optional(),
  metadata: metadata.optional(),
};

const tokenCount = z.int().min(0).max(1_000_000_000);

const spanInput = z
  .discriminatedUnion('type', [
    z.strictObject({
      ...spanShape,
      type: z.literal('llm'),
      model: text(200).optional(),
      inputTokens: tokenCount.optional(),
      outputTokens: tokenCount.optional(),
    }),
    z.strictObject({ ...spanShape, type: z.enum(['tool', 'retrieval', 'generic']) }),
  ])
  .refine(endsAfterStart, END_BEFORE_START)
  .refine((span) => span.parentSpanId !== span.id, {
    path: ['parentSpanId'],
    error: 'must not be the span itself',
  });

export const ingestBatchSchema = z
  .strictObject({
    traces: z.array(traceInput).max(MAX_BATCH_ITEMS).default([]),
    spans: z.array(spanInput).max(MAX_BATCH_ITEMS).default([]),
  })
  .refine(({ traces, spans }) => {
    const total = traces.length + spans.length;
    return total >= 1 && total <= MAX_BATCH_ITEMS;
  }, `must contain between 1 and ${MAX_BATCH_ITEMS} traces and spans in total`);

export const ingestAcceptedSchema = z.object({
  batchId: z.uuid().describe('Identifies the batch in server logs and in the dead-letter list.'),
  traces: z.int(),
  spans: z.int(),
});

export type TraceInput = z.infer<typeof traceInput>;
export type SpanInput = z.infer<typeof spanInput>;
export type IngestBatch = z.infer<typeof ingestBatchSchema>;
export type IngestAccepted = z.infer<typeof ingestAcceptedSchema>;
