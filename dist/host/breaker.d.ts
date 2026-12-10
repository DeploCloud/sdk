export declare const BREAKER_FAULTS = 5;
export declare const BREAKER_WINDOW_MS: number;
export declare const BREAKER_WAITS_MS: number[];
export interface BreakerState {
    faults: number[];
    trips: number;
    openUntil: number | null;
    lastFault: string | null;
}
export declare const closedBreaker: () => BreakerState;
export declare const isOpen: (s: BreakerState, now: number) => boolean;
export declare function recordFault(s: BreakerState, now: number, what: string): {
    state: BreakerState;
    opened: boolean;
};
