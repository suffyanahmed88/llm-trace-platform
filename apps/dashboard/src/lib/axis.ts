/**
 * Round axis values from zero up to at least `max`, in steps of 1, 2 or 5 times a power of ten.
 * The last one is the top of the axis.
 */
export function axisTicks(max: number, minStep = 0): number[] {
  const rough = Math.max(max / 4, minStep);
  if (rough <= 0) return [0];
  const power = 10 ** Math.floor(Math.log10(rough));
  const factor = [1, 2, 5, 10].find((candidate) => candidate * power >= rough * 0.999) ?? 10;
  const step = factor * power;
  const count = Math.max(1, Math.ceil((max / step) * 0.999));
  // Multiplying, then rounding, keeps 3 * 0.1 from becoming 0.30000000000000004.
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}
