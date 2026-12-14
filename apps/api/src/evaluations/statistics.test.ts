import { expect, it } from 'vitest';
import { wilsonInterval } from './statistics.js';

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
