const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  dateStyle: 'medium',
  timeStyle: 'medium',
});

export const formatInteger = (value: number): string => integer.format(value);
export const formatPercent = (value: number): string => percent.format(value);

/** In full below 10,000, then shortened: 9,999, 12.3K, 4M. */
export const formatCount = (value: number): string =>
  value < 10_000 ? integer.format(value) : compact.format(value);

/** Pages are rendered on the server, which does not know the visitor's time zone. */
export const formatDateTime = (iso: string): string => `${dateTime.format(new Date(iso))} UTC`;

export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(2)} s`;
  const seconds = Math.round(ms / 1_000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export const formatElapsed = (item: { startedAt: string; endedAt: string | null }): string =>
  item.endedAt === null
    ? 'Not finished'
    : formatDuration(Date.parse(item.endedAt) - Date.parse(item.startedAt));

/** Small amounts keep two significant digits, so that one cheap call does not look free. */
export function formatUsd(value: number): string {
  const digits = value === 0 || value >= 1 ? 2 : Math.min(10, 1 - Math.floor(Math.log10(value)));
  const formatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.max(2, digits),
  });
  return formatter.format(value);
}

/** The API sends money as a decimal string, or null if it is unknown. */
export const formatCost = (costUsd: string | null): string =>
  costUsd === null ? 'Unknown' : formatUsd(Number(costUsd));

const SCALE = 10;

/** Adds decimal strings exactly. Null if none of them is known. */
export function sumUsd(values: (string | null)[]): string | null {
  const known = values.filter((value) => value !== null);
  if (known.length === 0) return null;
  const units = known.reduce((sum, value) => {
    const [whole = '0', fraction = ''] = value.split('.');
    return sum + BigInt(whole + fraction.padEnd(SCALE, '0'));
  }, 0n);
  const digits = units.toString().padStart(SCALE + 1, '0');
  return `${digits.slice(0, -SCALE)}.${digits.slice(-SCALE)}`.replace(/\.?0+$/, '');
}
