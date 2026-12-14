import { z } from 'zod';
import { timestampOutput } from './values.js';

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: timestampOutput,
});

export type Project = z.infer<typeof projectSchema>;
