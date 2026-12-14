import { z } from 'zod';
import { jsonBytes, jsonValue } from './json.js';

const MAX_SCHEMA_BYTES = 8 * 1024;

const typeName = z.enum(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const size = z.int().min(0);

const schemaNode = z.strictObject({
  title: z.string().optional(),
  description: z.string().optional(),
  type: z.union([typeName, z.array(typeName).min(1)]).optional(),
  enum: z.array(scalar).min(1).max(100).optional(),
  const: scalar.optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minLength: size.optional(),
  maxLength: size.optional(),
  minItems: size.optional(),
  maxItems: size.optional(),
  required: z.array(z.string()).optional(),
  additionalProperties: z.boolean().optional(),
  get properties() {
    return z.record(z.string(), schemaNode).optional();
  },
  get items() {
    return schemaNode.optional();
  },
});

/**
 * A subset of JSON Schema. It has no references, combinators or patterns, so that a schema from a
 * client cannot make validation slow. Other keywords are rejected instead of being ignored.
 */
export const jsonSchemaInput = jsonValue
  .refine((value) => jsonBytes(value ?? null) <= MAX_SCHEMA_BYTES, 'must be at most 8 KiB')
  .pipe(schemaNode);

export type JsonSchema = z.infer<typeof schemaNode>;
