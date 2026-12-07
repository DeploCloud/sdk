// Deplo's API codes plus TIMEOUT; the message is not contract.
export const ERROR_CODES = [
  "NOT_FOUND",
  "FORBIDDEN",
  "BAD_INPUT",
  "CONFLICT",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "TIMEOUT",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class DeploError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "DeploError";
    this.code = code;
  }

  // Whatever the host rejected with becomes a DeploError; an unknown code reads as INTERNAL.
  static from(e: unknown): DeploError {
    if (e instanceof DeploError) return e;
    const o = (typeof e === "object" && e) || {};
    const code = (o as { code?: unknown }).code;
    const message = (o as { message?: unknown }).message;
    return new DeploError(
      (ERROR_CODES as readonly unknown[]).includes(code) ? (code as ErrorCode) : "INTERNAL",
      typeof message === "string" ? message : String(e),
    );
  }
}
