// Deplo's API codes that can reach an extension, plus TIMEOUT; the message is not contract.
// TWO_FACTOR_REQUIRED and GITHUB_LIMITED never do: no badge has 2FA, no v1 action reaches GitHub.
export const ERROR_CODES = [
  "NOT_FOUND",
  "FORBIDDEN",
  "BAD_INPUT",
  "CONFLICT",
  "RATE_LIMITED",
  "SERVER_UNREACHABLE",
  "SERVER_OUTDATED",
  "UNAVAILABLE",
  "TIMEOUT",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

// The HTTP status Deplo answers with when a route's handler throws a DeploError.
export const HTTP_STATUS: Record<ErrorCode | "UNAUTHENTICATED", number> = {
  UNAUTHENTICATED: 401,
  BAD_INPUT: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  SERVER_UNREACHABLE: 503,
  SERVER_OUTDATED: 503,
  UNAVAILABLE: 503,
  TIMEOUT: 504,
};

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
