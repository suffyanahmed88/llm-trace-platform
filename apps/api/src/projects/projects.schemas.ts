import { z } from 'zod';
import { text, timestampOutput } from '../common/validation.js';

export const createProjectSchema = z.strictObject({ name: text(100) });
export const createApiKeySchema = z.strictObject({ name: text(100) });

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: timestampOutput,
});

export const apiKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  displayPrefix: z.string(),
  createdAt: timestampOutput,
  lastUsedAt: timestampOutput.nullable(),
  revokedAt: timestampOutput.nullable(),
});

export const createdApiKeySchema = apiKeySchema.extend({
  key: z.string().describe('The full API key. Shown only in this response.'),
});

export type Project = z.infer<typeof projectSchema>;
export type ApiKey = z.infer<typeof apiKeySchema>;
export type CreatedApiKey = z.infer<typeof createdApiKeySchema>;
