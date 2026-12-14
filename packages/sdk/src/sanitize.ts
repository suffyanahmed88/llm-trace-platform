/*
 * The API rejects a batch as a whole if one item is invalid. Values from the host application are
 * therefore made valid here, so that one odd prompt cannot cost the traces around it.
 */

const MAX_DEPTH = 64;
const MAX_NODES = 100_000;

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Postgres cannot store null characters or unpaired surrogates. */
const clean = (value: string): string => value.replaceAll('\u0000', '�').toWellFormed();

export function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  return clean(value.slice(0, maxLength));
}

export const isValidId = (value: unknown): boolean =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);

export const isTokenCount = (value: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= 1_000_000_000;

/**
 * Copies a value into plain JSON. It accepts what JSON.stringify rejects (cycles, bigint), replaces
 * what the API rejects, and throws only if the value is enormous or one of its getters throws.
 */
export function toJson(root: unknown): Json {
  let nodes = 0;
  const ancestors = new Set<object>();

  const convert = (value: unknown, depth: number): Json | undefined => {
    if (++nodes > MAX_NODES) throw new Error('The value has too many fields');
    switch (typeof value) {
      case 'string':
        return clean(value);
      case 'number':
        return Number.isFinite(value) ? value : String(value);
      case 'boolean':
        return value;
      case 'bigint':
        return value.toString();
      case 'object':
        return value === null ? null : convertObject(value, depth);
      case 'undefined':
      case 'function':
      case 'symbol':
        return undefined;
    }
  };

  const convertObject = (value: object, depth: number): Json | undefined => {
    if (ancestors.has(value)) return '[circular]';
    if (depth > MAX_DEPTH) return '[nested too deeply]';
    if (value instanceof Error) return { name: clean(value.name), message: clean(value.message) };
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
      return `[binary, ${value.byteLength} bytes]`;
    }
    ancestors.add(value);
    try {
      if ('toJSON' in value && typeof value.toJSON === 'function') {
        return convert((value.toJSON as () => unknown)(), depth);
      }
      if (Array.isArray(value)) return value.map((item) => convert(item, depth + 1) ?? null);
      const copy: [string, Json][] = [];
      for (const [key, child] of Object.entries(value)) {
        const converted = convert(child, depth + 1);
        if (converted !== undefined) copy.push([clean(key), converted]);
      }
      return Object.fromEntries(copy);
    } finally {
      ancestors.delete(value);
    }
  };

  return convert(root, 1) ?? null;
}
