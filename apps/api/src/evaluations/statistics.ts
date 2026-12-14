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
