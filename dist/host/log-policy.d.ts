export declare const SUPERFICIAL_DAYS = 14;
export declare const LOG_MAX_ROWS = 1000000;
export declare function keepRows<R extends {
    superficial: boolean;
    createdAt: string;
}>(rows: R[], now: Date, max?: number): R[];
