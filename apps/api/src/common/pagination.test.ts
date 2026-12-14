import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeCursor, encodeCursor, toPage } from './pagination.js';

const position = { at: '2026-01-02T03:04:05.678Z', id: 'trace-1' };
const idSchema = z.string().max(64);
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('cursor', () => {
  it('round-trips a position', () => {
    expect(decodeCursor(encodeCursor(position), idSchema)).toEqual(position);
  });

  it.each([
    ['not base64 JSON', '%%%'],
    ['wrong shape', encode({ at: position.at })],
    ['invalid timestamp', encode(['yesterday', 'id'])],
    ['timestamp Postgres cannot store', encode(['0000-01-01T00:00:00Z', 'id'])],
    ['invalid id', encode([position.at, 'x'.repeat(65)])],
  ])('rejects %s', (_name, cursor) => {
    expect(() => decodeCursor(cursor, idSchema)).toThrow('The cursor is not valid');
  });
});

describe('toPage', () => {
  const rows = ['a', 'b', 'c'].map((id) => ({ at: position.at, id }));

  it('drops the look-ahead row and points the cursor at the last returned row', () => {
    const page = toPage(rows, 2, (row) => row);
    expect(page.data.map((row) => row.id)).toEqual(['a', 'b']);
    expect(page.nextCursor).not.toBeNull();
    expect(decodeCursor(page.nextCursor ?? '', idSchema)).toEqual(rows[1]);
  });

  it('has no cursor on an exactly full last page', () => {
    expect(toPage(rows, 3, (row) => row).nextCursor).toBeNull();
  });
});
