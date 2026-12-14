import { describe, expect, it } from 'vitest';
import { axisTicks } from './axis';

describe('axisTicks', () => {
  it.each([
    [100, [0, 50, 100]],
    [7, [0, 2, 4, 6, 8]],
    [0.31, [0, 0.1, 0.2, 0.3, 0.4]],
    [0.0012, [0, 0.0005, 0.001, 0.0015]],
  ])('covers %d with round steps', (max, expected) => {
    expect(axisTicks(max)).toEqual(expected);
  });

  it('does not go below the smallest useful step', () => {
    expect(axisTicks(2, 1)).toEqual([0, 1, 2]);
    expect(axisTicks(0, 1)).toEqual([0, 1]);
  });

  it('has only a baseline when there is nothing to measure', () => {
    expect(axisTicks(0)).toEqual([0]);
  });
});
