import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from './errors.js';
import { timestampInput } from './validation.js';

/** The position of one row in a list ordered by (time DESC, id DESC). */
export interface Position {
  at: string;
  id: string;
}

/**
 * Cursors are opaque to clients but not secret or signed. A forged cursor can only choose where a
 * list starts; the project filter is applied separately on every query.
 */
export function encodeCursor(position: Position): string {
  return Buffer.from(JSON.stringify([position.at, position.id])).toString('base64url');
}

export function decodeCursor(cursor: string, idSchema: z.ZodType<string>): Position {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const [at, id] = z.tuple([timestampInput, idSchema]).parse(decoded);
    return { at, id };
  } catch {
    throw new ApiError(HttpStatus.BAD_REQUEST, 'invalid_cursor', 'The cursor is not valid');
  }
}

export const pageQueryShape = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
};

export const pageQuerySchema = z.strictObject(pageQueryShape);
export type PageQuery = z.infer<typeof pageQuerySchema>;

export const pageSchema = <Item extends z.ZodType>(item: Item) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export interface Page<Item> {
  data: Item[];
  nextCursor: string | null;
}

/** Builds a page from a query that fetched `limit + 1` rows; the extra row means there is more. */
export function toPage<Item>(
  rows: Item[],
  limit: number,
  positionOf: (item: Item) => Position,
): Page<Item> {
  const data = rows.slice(0, limit);
  const last = data.at(-1);
  const hasMore = rows.length > limit && last !== undefined;
  return { data, nextCursor: hasMore ? encodeCursor(positionOf(last)) : null };
}

/** For the admin lists, which are ordered by creation time and have UUID keys. */
export const creationPosition = (row: { createdAt: string; id: string }): Position => ({
  at: row.createdAt,
  id: row.id,
});

export const uuidCursor = (cursor: string | undefined): Position | undefined =>
  cursor === undefined ? undefined : decodeCursor(cursor, z.uuid());
