export declare const ERROR_CODES: readonly ["NOT_FOUND", "FORBIDDEN", "BAD_INPUT", "CONFLICT", "RATE_LIMITED", "SERVER_UNREACHABLE", "SERVER_OUTDATED", "UNAVAILABLE", "TIMEOUT", "INTERNAL"];
export type ErrorCode = (typeof ERROR_CODES)[number];
export declare const HTTP_STATUS: Record<ErrorCode | "UNAUTHENTICATED", number>;
export declare class DeploError extends Error {
    readonly code: ErrorCode;
    constructor(code: ErrorCode, message: string);
    static from(e: unknown): DeploError;
}
