import { expect, it } from 'vitest';
import { contentHash } from './content-hash.js';

const hash = (value: unknown) => contentHash(value).toString('hex');

it('ignores the order of keys but not the order of lists', () => {
  expect(hash({ a: 1, b: { c: 2, d: 3 } })).toBe(hash({ b: { d: 3, c: 2 }, a: 1 }));
  expect(hash([1, 2])).not.toBe(hash([2, 1]));
});

it('treats a missing key like undefined, but not like null', () => {
  expect(hash({ a: undefined })).toBe(hash({}));
  expect(hash({ a: null })).not.toBe(hash({}));
});
