import { describe, expect, it } from 'vitest';
import {
  adjustForMultipleTests,
  exactMcNemar,
  pairedDifference,
  wilsonInterval,
} from './statistics.js';

it.each([
  // Reference values from Newcombe (1998), Statistics in Medicine 17, table I, method 3.
  [81, 263, 0.2553, 0.3662],
  [15, 148, 0.0624, 0.1605],
  [0, 20, 0, 0.1611],
  [1, 29, 0.0061, 0.1718],
])('gives the published Wilson interval for %d of %d', (successes, total, low, high) => {
  const interval = wilsonInterval(successes, total);
  expect(interval.low).toBeCloseTo(low, 4);
  expect(interval.high).toBeCloseTo(high, 4);
});

it('knows nothing without a sample', () => {
  expect(wilsonInterval(0, 0)).toEqual({ low: 0, high: 1 });
});

describe('paired difference', () => {
  it.each([
    // Reference values from Newcombe (1998), Statistics in Medicine 17, 2635-2650, table III.
    [36, 12, 2, 0, 0.0569, 0.3404],
    [20, 12, 2, 16, 0.0562, 0.3292],
    [36, 14, 0, 0, 0.1528, 0.4167],
    [18, 14, 0, 18, 0.1441, 0.3963],
    [1, 97, 1, 1, 0.8736, 0.985],
    [0, 30, 0, 0, 0.8395, 1],
    [54, 0, 0, 0, -0.0664, 0.0664],
  ])(
    'gives the published interval for %d, %d, %d, %d',
    (both, onlyRun, onlyBaseline, neither, low, high) => {
      const result = pairedDifference({ both, onlyRun, onlyBaseline, neither });
      expect(result.low).toBeCloseTo(low, 3);
      expect(result.high).toBeCloseTo(high, 3);
      // Swapping the runs mirrors the result.
      const swapped = pairedDifference({
        both,
        onlyRun: onlyBaseline,
        onlyBaseline: onlyRun,
        neither,
      });
      expect(swapped.low).toBeCloseTo(-result.high, 10);
      expect(swapped.passRate).toBeCloseTo(-result.passRate, 10);
    },
  );
});

describe('exact McNemar test', () => {
  it.each([
    [0, 0, 1],
    [3, 3, 1],
    [5, 0, 0.0625],
    [6, 0, 0.03125],
    [0, 6, 0.03125],
    // 2 * (1 + 12 + 66) / 2^12
    [10, 2, 158 / 4096],
  ])('gives %d improved and %d regressed a p-value of %d', (improved, regressed, pValue) => {
    expect(exactMcNemar(improved, regressed)).toBeCloseTo(pValue, 12);
  });

  it('stays exact for the largest dataset', () => {
    expect(exactMcNemar(500, 500)).toBe(1);
    expect(exactMcNemar(1_000, 0)).toBeGreaterThan(0);
    expect(exactMcNemar(1_000, 0)).toBeLessThan(1e-300);
  });
});

it('adjusts p-values for their number and keeps their order', () => {
  expect(adjustForMultipleTests([0.04, 0.01, 0.03])).toEqual([0.06, 0.03, 0.06]);
  expect(adjustForMultipleTests([0.9, 0.8])).toEqual([1, 1]);
  expect(adjustForMultipleTests([])).toEqual([]);
});
