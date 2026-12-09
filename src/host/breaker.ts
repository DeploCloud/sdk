// Decided with the first host (architecture section 14): 5 faults in 10 minutes open the breaker;
// it waits 1 min, 5 min, 30 min, 2 h, then 6 h at most, and a person can close it at once.
export const BREAKER_FAULTS = 5;
export const BREAKER_WINDOW_MS = 10 * 60_000;
export const BREAKER_WAITS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000];

export interface BreakerState {
  faults: number[];
  // How many times it opened since a person last closed it.
  trips: number;
  openUntil: number | null;
  lastFault: string | null;
}

export const closedBreaker = (): BreakerState => ({
  faults: [],
  trips: 0,
  openUntil: null,
  lastFault: null,
});

export const isOpen = (s: BreakerState, now: number) => s.openUntil !== null && s.openUntil > now;

// A crash, a timeout or memory over the limit; returns the state and whether it just opened.
export function recordFault(
  s: BreakerState,
  now: number,
  what: string,
): { state: BreakerState; opened: boolean } {
  const faults = [...s.faults.filter((t) => now - t < BREAKER_WINDOW_MS), now];
  if (faults.length < BREAKER_FAULTS)
    return { state: { ...s, faults, lastFault: what }, opened: false };
  const wait = BREAKER_WAITS_MS[Math.min(s.trips, BREAKER_WAITS_MS.length - 1)] as number;
  return {
    state: { faults: [], trips: s.trips + 1, openUntil: now + wait, lastFault: what },
    opened: true,
  };
}
