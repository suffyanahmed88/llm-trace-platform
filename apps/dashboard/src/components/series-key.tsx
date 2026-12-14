export const seriesColor = (slot: number | null): string => `var(--series-${slot ?? 'other'})`;

/** The coloured mark that stands next to a series name. The name itself stays in text colour. */
export function SeriesKey({ slot }: { slot: number | null }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-2.5 shrink-0 rounded-xs"
      style={{ background: seriesColor(slot) }}
    />
  );
}
