import { z } from 'zod';

export const pageQueryShape = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
};

export const pageQuerySchema = z.strictObject(pageQueryShape);

/** For lists ordered by a number, such as a position, where the cursor is the last number. */
export const numberPageQueryShape = {
  ...pageQueryShape,
  cursor: z.coerce.number().int().min(0).max(1_000_000).optional(),
};

export const numberPageQuerySchema = z.strictObject(numberPageQueryShape);

export const pageSchema = <Item extends z.ZodType>(item: Item) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export type PageQuery = z.infer<typeof pageQuerySchema>;
export type NumberPageQuery = z.infer<typeof numberPageQuerySchema>;

export interface Page<Item> {
  data: Item[];
  nextCursor: string | null;
}
