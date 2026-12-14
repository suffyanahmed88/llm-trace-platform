import { z } from 'zod';
import { jsonBytes, jsonValue, metadata } from './json.js';
import { clientId, text, timestampOutput } from './values.js';

export const MAX_DATASET_ITEMS = 1_000;
export const MAX_ITEM_BYTES = 64 * 1024;

const datasetItemInputSchema = z
  .strictObject({
    key: clientId.describe('Identifies the item within a version'),
    input: jsonValue.refine((value) => value != null, 'is required'),
    expected: jsonValue.optional().describe('Leave it out if there is no single right answer'),
    metadata: metadata.optional(),
  })
  .refine((item) => jsonBytes(item) <= MAX_ITEM_BYTES, `must be at most ${MAX_ITEM_BYTES} bytes`);

export const datasetVersionInputSchema = z.strictObject({
  description: text(500).optional(),
  items: z
    .array(datasetItemInputSchema)
    .min(1)
    .max(MAX_DATASET_ITEMS)
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach(({ key }, index) => {
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', path: [index, 'key'], message: 'is used twice' });
        }
        seen.add(key);
      });
    }),
});

export const itemFromSpanSchema = z.strictObject({
  traceId: clientId,
  spanId: clientId,
  key: clientId.optional().describe('Defaults to the span ID'),
  expected: jsonValue.optional().describe("Defaults to the span's output"),
});

export const datasetParamsSchema = z.strictObject({ datasetId: clientId });
export const datasetVersionParamsSchema = z.strictObject({
  datasetId: clientId,
  version: z.coerce.number().int().min(1).max(1_000_000),
});

export const datasetSchema = z.object({
  id: z.string(),
  latestVersion: z.int(),
  itemCount: z.int().describe('Items in the latest version'),
  createdAt: timestampOutput,
  updatedAt: timestampOutput.describe('When the latest version was published'),
});

export const datasetVersionSchema = z.object({
  datasetId: z.string(),
  version: z.int(),
  itemCount: z.int(),
  description: z.string().nullable(),
  createdAt: timestampOutput,
});

export const datasetItemSchema = z.object({
  key: z.string(),
  position: z.int(),
  input: z.unknown(),
  expected: z.unknown().describe('null if the item has no expected output'),
  metadata: z.unknown(),
  source: z
    .object({ traceId: z.string(), spanId: z.string() })
    .nullable()
    .describe('The span the item was created from'),
});

export type DatasetItemInput = z.infer<typeof datasetItemInputSchema>;
export type DatasetVersionInput = z.infer<typeof datasetVersionInputSchema>;
export type ItemFromSpan = z.infer<typeof itemFromSpanSchema>;
export type Dataset = z.infer<typeof datasetSchema>;
export type DatasetVersion = z.infer<typeof datasetVersionSchema>;
export type DatasetItem = z.infer<typeof datasetItemSchema>;
