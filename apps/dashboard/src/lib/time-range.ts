const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const RANGES = {
  '1h': { label: 'Last hour', ms: HOUR, bucket: 'minute', bucketMs: MINUTE },
  '24h': { label: 'Last 24 hours', ms: DAY, bucket: 'hour', bucketMs: HOUR },
  '7d': { label: 'Last 7 days', ms: 7 * DAY, bucket: 'day', bucketMs: DAY },
  '30d': { label: 'Last 30 days', ms: 30 * DAY, bucket: 'day', bucketMs: DAY },
} as const;

export type RangeKey = keyof typeof RANGES;

export const isRange = (value: string | undefined): value is RangeKey =>
  value !== undefined && Object.hasOwn(RANGES, value);

/** Start of a range that ends now, for the API. */
export const rangeStart = (range: RangeKey): string =>
  new Date(Date.now() - RANGES[range].ms).toISOString();

/**
 * The buckets of a range that ends at `now`, oldest first, aligned the way the API aligns them. The
 * last one contains `now` and is still filling up.
 */
export function bucketWindow(range: RangeKey, now = Date.now()) {
  const { ms, bucket, bucketMs } = RANGES[range];
  const last = Math.floor(now / bucketMs) * bucketMs;
  const count = ms / bucketMs;
  const starts = Array.from({ length: count }, (_, i) =>
    new Date(last - (count - 1 - i) * bucketMs).toISOString(),
  );
  return { bucket, starts, to: new Date(now).toISOString() };
}
