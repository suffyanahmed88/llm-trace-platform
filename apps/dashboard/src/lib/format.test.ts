import { describe, expect, it } from 'vitest';
import { formatCost, formatCount, formatDuration, formatUsd, sumUsd } from './format';

describe('money', () => {
  it.each([
    [0, '$0.00'],
    [0.000675, '$0.00068'],
    [0.05, '$0.05'],
    [0.999, '$1.00'],
    [1234.5, '$1,234.50'],
  ])('formats %d as %s', (value, expected) => {
    expect(formatUsd(value)).toBe(expected);
  });

  it('does not show an unknown cost as zero', () => {
    expect(formatCost(null)).toBe('Unknown');
    expect(formatCost('0')).toBe('$0.00');
  });

  it('adds decimal strings without floating-point error', () => {
    expect(sumUsd(['0.1', '0.2', null])).toBe('0.3');
    expect(sumUsd(['12', '0.0000000001'])).toBe('12.0000000001');
    expect(sumUsd(['100'])).toBe('100');
    expect(sumUsd(['0'])).toBe('0');
    expect(sumUsd([null])).toBeNull();
  });
});

it('formats counts and durations', () => {
  expect(formatCount(9_999)).toBe('9,999');
  expect(formatCount(12_345)).toBe('12.3K');
  expect(formatDuration(12.4)).toBe('12 ms');
  expect(formatDuration(1_500)).toBe('1.50 s');
  expect(formatDuration(119_600)).toBe('2 min 0 s');
});
