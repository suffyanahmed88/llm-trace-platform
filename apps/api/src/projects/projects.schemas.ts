import { text, timestampOutput } from '@llm-trace/contracts';
import { z } from 'zod';

export const createProjectSchema = z.strictObject({ name: text(100) });
export const createApiKeySchema = z.strictObject({ name: text(100) });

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

export type ApiKey = z.infer<typeof apiKeySchema>;
export type CreatedApiKey = z.infer<typeof createdApiKeySchema>;
