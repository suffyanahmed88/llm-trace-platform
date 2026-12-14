import { createHash } from 'node:crypto';

/** SHA-256 of a JSON value that does not depend on the order of object keys. */
export const contentHash = (value: unknown): Buffer =>
  createHash('sha256').update(JSON.stringify(value, sortKeys)).digest();

function sortKeys(_key: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}
