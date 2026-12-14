import { createHash, randomBytes } from 'node:crypto';

const KEY_PREFIX = 'ltp_';
const KEY_PATTERN = /^ltp_[A-Za-z0-9_-]{43}$/;
const DISPLAY_PREFIX_LENGTH = 12;

export interface GeneratedApiKey {
  /** Shown to the caller once and never stored. */
  key: string;
  displayPrefix: string;
  hash: Buffer;
}

export function generateApiKey(): GeneratedApiKey {
  const key = KEY_PREFIX + randomBytes(32).toString('base64url');
  return { key, displayPrefix: key.slice(0, DISPLAY_PREFIX_LENGTH), hash: sha256(key) };
}

export const isWellFormedApiKey = (value: string): boolean => KEY_PATTERN.test(value);

/**
 * A plain digest is enough here: keys hold 256 random bits, so unlike passwords they cannot be
 * guessed offline, and a slow hash would only add latency to every request.
 */
export const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();
