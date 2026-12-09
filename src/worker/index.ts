import { createClient, type DeploClient } from "../v1/client.js";
import { DeploError } from "../v1/errors.js";
import type { SlotContent, SlotContext, SlotName } from "../v1/slots.js";
import type { JobState } from "../v1/types.js";

export { LOCALES, type Locale } from "../manifest/locales.js";
export type { ActionName, InstanceActionName } from "../v1/catalog.js";
export type { DeploClient, Table } from "../v1/client.js";
export { DeploError, ERROR_CODES, type ErrorCode, HTTP_STATUS } from "../v1/errors.js";
export { EVENTS, type EventName, type EventPayload } from "../v1/events.js";
export { format, type Params, type Translate, translator } from "../v1/i18n.js";
export { SLOTS, type SlotContent, type SlotContext, type SlotName } from "../v1/slots.js";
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
// Ten a second on average: room for a billing's nightly run, not for a runaway loop.
export const ROUTE_RATE_PER_MINUTE = 600;
export const MAX_BODY_BYTES = 256 * 1024;

export function waitFor(
  jobId: string,
  opts: { timeoutMs: number; continuation: string; state?: unknown },
): WaitFor {
  return { wait: { jobId, ...opts, timeoutMs: Math.min(opts.timeoutMs, MAX_WAIT_MS) } };
}

type Handler<C, R = unknown> = (ctx: C) => R | Promise<R>;

// Anything with zod's safeParse: route() checks with it, the build describes it in openapi.json.
export interface Schema<T = unknown> {
  safeParse(
    v: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

export interface RouteSpec<B = unknown, Q = unknown> {
  summary: string;
  description?: string;
  body?: Schema<B>;
  query?: Schema<Q>;
  // The answers that are not errors, by status; null for an empty body.
  responses: Record<number, Schema | null>;
}

export type RouteHandler = Handler<RequestContext, Response | WaitFor> & { spec?: RouteSpec };

function checked<T>(schema: Schema<T> | undefined, value: unknown, where: string): T {
  if (!schema) return value as T;
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new DeploError(
    "BAD_INPUT",
    r.error.issues.map((i) => `${[where, ...i.path].join(".")}: ${i.message}`).join("; "),
  );
}

// input() checks body and query against the spec; the handler calls it after its own guards.
export function route<B = unknown, Q = Record<string, string>>(
  spec: RouteSpec<B, Q>,
  handler: (
    ctx: RequestContext,
    input: () => { body: B; query: Q },
  ) => Response | WaitFor | Promise<Response | WaitFor>,
): RouteHandler {
  const run: RouteHandler = (ctx) =>
    handler(ctx, () => ({
      body: checked(spec.body, ctx.body, "body"),
      query: checked(spec.query, ctx.query, "query"),
    }));
  run.spec = spec as RouteSpec;
  return run;
}

export interface WorkerDefinition {
  onSchedule?: Record<string, Handler<ScheduleContext>>;
  onEvent?: Record<string, Handler<EventContext>>;
  functions?: Record<string, Handler<FunctionContext>>;
  // Keyed "METHOD /path", exactly as the manifest's routes.
  routes?: Record<string, RouteHandler>;
  continuations?: Record<string, Handler<ContinuationContext, Response>>;
  // Keyed by the slot of each "ui.slot: <name>" permission.
  slots?: Partial<Record<SlotName, Handler<SlotContext, SlotContent>>>;
}

// The worker module's default export; the host reads the handlers from it.
export function defineWorker<const W extends WorkerDefinition>(
  worker: W,
): W & { apiVersion: "v1" } {
  return { ...worker, apiVersion: "v1" };
}
