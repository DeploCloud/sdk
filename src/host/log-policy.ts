// Decided with the first host (architecture section 14): an allowed read is superficial and goes
// after 14 days; past the row cap the oldest superficial rows go first, and a write or a deny never does.
export const SUPERFICIAL_DAYS = 14;
export const LOG_MAX_ROWS = 1_000_000;

export function keepRows<R extends { superficial: boolean; createdAt: string }>(
  rows: R[],
  now: Date,
  max = LOG_MAX_ROWS,
): R[] {
  const cutoff = new Date(now.getTime() - SUPERFICIAL_DAYS * 86_400_000).toISOString();
  const kept = rows.filter((r) => !r.superficial || r.createdAt >= cutoff);
  let over = kept.length - max;
  if (over <= 0) return kept;
  return kept.filter((r) => !(r.superficial && over-- > 0));
}
