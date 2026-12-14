import { describe, expect, it } from 'vitest';
import { cleanText, toJson } from '../src/sanitize.js';

describe('toJson', () => {
  it('keeps ordinary JSON unchanged', () => {
    const value = { a: [1, 'two', null, true, { b: {} }] };
    expect(toJson(value)).toEqual(value);
  });

  it('converts values that JSON cannot hold', () => {
    const value = {
      big: 10n,
      date: new Date(0),
      error: new RangeError('no'),
      bytes: Buffer.from('abc'),
      infinite: Infinity,
      missing: undefined,
      list: [undefined],
    };
    expect(toJson(value)).toEqual({
      big: '10',
      date: '1970-01-01T00:00:00.000Z',
      error: { name: 'RangeError', message: 'no' },
      bytes: '[binary, 3 bytes]',
      infinite: 'Infinity',
      list: [null],
    });
  });

  it('marks cycles but allows the same object twice', () => {
    const shared = { x: 1 };
    const value: Record<string, unknown> = { first: shared, second: shared };
    value['self'] = value;
    expect(toJson(value)).toEqual({ first: shared, second: shared, self: '[circular]' });
  });

  it('replaces characters that the API rejects', () => {
    expect(toJson({ 'k\u0000': 'a\u0000b\ud800' })).toEqual({ 'k�': 'a�b�' });
  });

  it('cuts deep nesting at the limit of the API', () => {
    let value: unknown = 'leaf';
    for (let i = 0; i < 100; i++) value = [value];
    const json = JSON.stringify(toJson(value));
    expect(json).toBe(`${'['.repeat(64)}"[nested too deeply]"${']'.repeat(64)}`);
  });

  it('refuses values with an extreme number of fields', () => {
    expect(() => toJson(new Array(200_000).fill(0))).toThrow('too many fields');
  });
});

it('cleanText cuts text without leaving half a character', () => {
  expect(cleanText('ab\u{1F600}', 3)).toBe('ab�');
  expect(cleanText('', 10)).toBeUndefined();
});
