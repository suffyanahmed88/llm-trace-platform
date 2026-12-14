import { describe, expect, it } from 'vitest';
import { generateApiKey, isWellFormedApiKey, sha256 } from './api-key.js';

describe('API keys', () => {
  it('generates unique, well-formed keys with a matching hash', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).not.toBe(b.key);
    expect(isWellFormedApiKey(a.key)).toBe(true);
    expect(a.key.startsWith(a.displayPrefix)).toBe(true);
    expect(sha256(a.key).equals(a.hash)).toBe(true);
  });

  it.each(['', 'ltp_', 'ltp_short', `sk_${'a'.repeat(43)}`, `ltp_${'a'.repeat(42)}!`])(
    'rejects %j before any database lookup',
    (value) => {
      expect(isWellFormedApiKey(value)).toBe(false);
    },
  );
});
