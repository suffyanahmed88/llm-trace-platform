const Z_95 = 1.959964;

/**
 * Wilson score interval for a proportion. Unlike the textbook interval it stays inside 0 to 1 and
 * remains usable for small samples and for rates near 0 or 1.
 */
export function wilsonInterval(successes: number, total: number): { low: number; high: number } {
  if (total === 0) return { low: 0, high: 1 };
  const rate = successes / total;
  const z2 = Z_95 ** 2 / total;
  const center = (rate + z2 / 2) / (1 + z2);
  const margin = (Z_95 / (1 + z2)) * Math.sqrt((rate * (1 - rate)) / total + z2 / (4 * total));
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
}

/** The same items in two runs, counted by whether they passed. */
export interface PairedCounts {
  both: number;
  onlyBaseline: number;
  onlyRun: number;
  neither: number;
}

/**
 * Pass rate of the run minus that of the baseline, with a 95% interval for paired proportions:
 * Newcombe (1998), Statistics in Medicine 17, 2635-2650, method 10. Both runs saw the same items, so
 * an interval for independent samples would usually be too wide.
 */
export function pairedDifference({ both, onlyBaseline, onlyRun, neither }: PairedCounts): {
  passRate: number;
  low: number;
  high: number;
} {
  const total = both + onlyBaseline + onlyRun + neither;
  const passedNow = both + onlyRun;
  const passedBefore = both + onlyBaseline;
  const now = wilsonInterval(passedNow, total);
  const before = wilsonInterval(passedBefore, total);
  const nowBelow = passedNow / total - now.low;
  const nowAbove = now.high - passedNow / total;
  const beforeBelow = passedBefore / total - before.low;
  const beforeAbove = before.high - passedBefore / total;

  // Correlation between the runs, with Newcombe's continuity correction.
  const product = both * neither - onlyBaseline * onlyRun;
  const numerator = product > 0 ? Math.max(product - total / 2, 0) : product;
  const margins = passedNow * (total - passedNow) * passedBefore * (total - passedBefore);
  const correlation = margins === 0 ? 0 : numerator / Math.sqrt(margins);

  const reach = (a: number, b: number) =>
    Math.sqrt(Math.max(0, a ** 2 - 2 * correlation * a * b + b ** 2));
  const passRate = (passedNow - passedBefore) / total;
  return {
    passRate,
    low: Math.max(-1, passRate - reach(nowBelow, beforeAbove)),
    high: Math.min(1, passRate + reach(nowAbove, beforeBelow)),
  };
}

/**
 * Exact two-sided McNemar test. Without a real difference, an item that changed is as likely to
 * have improved as to have regressed. Unchanged items say nothing about that. At most five changed
 * items can never give a value below 0.05.
 */
export function exactMcNemar(improved: number, regressed: number): number {
  const changed = improved + regressed;
  // Datasets have at most 1,000 items, so this does not underflow.
  let probability = 0.5 ** changed;
  let tail = 0;
  for (let k = 0; k <= Math.min(improved, regressed); k += 1) {
    tail += probability;
    probability *= (changed - k) / (k + 1);
  }
  return Math.min(1, 2 * tail);
}

/**
 * Holm's adjustment. With many scorers, one of them is likely to look significant by chance; this
 * keeps the chance of any such false alarm at the chosen level.
 */
export function adjustForMultipleTests(pValues: number[]): number[] {
  const adjusted: number[] = [];
  let highest = 0;
  [...pValues.entries()]
    .sort(([, a], [, b]) => a - b)
    .forEach(([index, pValue], rank) => {
      highest = Math.max(highest, Math.min(1, pValue * (pValues.length - rank)));
      adjusted[index] = highest;
    });
  return adjusted;
}
