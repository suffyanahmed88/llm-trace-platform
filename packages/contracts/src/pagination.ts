import { z } from 'zod';

export const pageQueryShape = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
};

export const pageQuerySchema = z.strictObject(pageQueryShape);

export const pageSchema = <Item extends z.ZodType>(item: Item) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export type PageQuery = z.infer<typeof pageQuerySchema>;

export interface Page<Item> {
  data: Item[];
  nextCursor: string | null;
}
