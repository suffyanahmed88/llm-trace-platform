import { formatCost } from '@/lib/format';

/** Distinguishes "no model calls", "no price" and "only part of the cost is known". */
export function Cost({
  costUsd,
  unpricedSpans,
}: {
  costUsd: string | null;
  unpricedSpans: number;
}) {
  if (costUsd === null) {
    return <span className="text-muted">{unpricedSpans === 0 ? 'None' : 'Unknown'}</span>;
  }
  return unpricedSpans === 0 ? formatCost(costUsd) : `over ${formatCost(costUsd)}`;
}
