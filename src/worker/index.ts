import { createClient, type DeploClient } from "../v1/client.js";
import type { JobState } from "../v1/types.js";

export { LOCALES, type Locale } from "../manifest/locales.js";
export type { ActionName, InstanceActionName } from "../v1/catalog.js";
export type { DeploClient, Table } from "../v1/client.js";
export { DeploError, ERROR_CODES, type ErrorCode, HTTP_STATUS } from "../v1/errors.js";
export { format, type Params, type Translate, translator } from "../v1/i18n.js";
export type * from "../v1/types.js";

// The one function the Extension Host puts in the runtime.
interface Bridge {
  call(action: string, input: unknown): Promise<unknown>;
}

function bridge(): Bridge {
  const b = (globalThis as { __deplo?: Bridge }).__deplo;
  if (!b) throw new Error("No Deplo bridge: this code runs only inside the Extension Host");
  return b;
}

// Calls go through the bridge lazily, so importing the SDK outside the host does not throw.
export const deplo: DeploClient = createClient((action, input) => bridge().call(action, input));

export interface ScheduleContext {
  scheduleId: string;
  firedAt: string;
  // The instance's default language: nobody is behind a cron.
  locale: string;
}

export interface EventContext {
  event: string;
  payload: unknown;
  locale: string;
}

// Only a click carries a person; a cron, an event or a request never does.
export interface FunctionContext {
  input: unknown;
  user: { id: string; name: string };
  // null on a staff page: the instance area has no team.
  teamId: string | null;
  locale: string;
}

export interface RequestContext {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  // Lower-cased; Deplo strips Authorization and cookies before the worker sees them.
  headers: Record<string, string>;
  // Parsed JSON, or null for an empty body.
  body: unknown;
  // The id of the row whose hash matched the bearer, when the route declares auth.
  auth: { table: string; id: string } | null;
  ip: string;
  receivedAt: string;
}

export interface Response {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

// Tells Deplo to hold the request until a job settles, then answer through a continuation.
export interface WaitFor {
  wait: { jobId: string; timeoutMs: number; continuation: string; state?: unknown };
}

export interface ContinuationContext {
  request: RequestContext;
  job: JobState;
  // True when the wait ran out before the job settled; job.status is then "running".
  timedOut: boolean;
  state: unknown;
}

export const MAX_WAIT_MS = 15 * 60_000;
// worker.timeoutMs counts only the worker's own code; waiting on Deplo counts here instead.
export const ACTION_TIMEOUT_MS = 10_000;
export const MAX_INVOCATION_MS = 60_000;
// Checked by Deplo before the worker wakes: per bearer row, or per address on an open route.
export const ROUTE_RATE_PER_MINUTE = 120;
export const MAX_BODY_BYTES = 256 * 1024;

export function waitFor(
  jobId: string,
  opts: { timeoutMs: number; continuation: string; state?: unknown },
): WaitFor {
  return { wait: { jobId, ...opts, timeoutMs: Math.min(opts.timeoutMs, MAX_WAIT_MS) } };
}

type Handler<C, R = unknown> = (ctx: C) => R | Promise<R>;

export interface WorkerDefinition {
  onSchedule?: Record<string, Handler<ScheduleContext>>;
  onEvent?: Record<string, Handler<EventContext>>;
  functions?: Record<string, Handler<FunctionContext>>;
  // Keyed "METHOD /path", exactly as the manifest's routes.
  routes?: Record<string, Handler<RequestContext, Response | WaitFor>>;
  continuations?: Record<string, Handler<ContinuationContext, Response>>;
}

// The worker module's default export; the host reads the handlers from it.
export function defineWorker<const W extends WorkerDefinition>(
  worker: W,
): W & { apiVersion: "v1" } {
  return { ...worker, apiVersion: "v1" };
}
