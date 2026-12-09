import { DeploError } from "../../v1/errors.js";
import type { Response, RouteSpec, WaitFor, WorkerDefinition } from "../../worker/index.js";

export type WorkerKind =
  | "functions"
  | "routes"
  | "continuations"
  | "onSchedule"
  | "onEvent"
  | "slots";

export interface WorkerCall {
  kind: WorkerKind;
  name: string;
  ctx: unknown;
  // For a continuation: the route it answers, whose spec the answer must fit.
  route?: string;
}

// An answer its spec does not describe is a 500, so the published openapi.json cannot drift.
function conforms(spec: RouteSpec | undefined, out: Response, what: string): Response {
  if (!spec || out.status >= 400) return out;
  if (!(out.status in spec.responses))
    throw new DeploError("INTERNAL", `${what} answered ${out.status}, not in its spec`);
  const r = spec.responses[out.status]?.safeParse(out.body);
  if (r && !r.success)
    throw new DeploError(
      "INTERNAL",
      `${what} answered a body its spec does not describe: ${r.error.issues
        .map((i) => `${["body", ...i.path].join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  return out;
}

// Runs one handler of the worker; the same code inside QuickJS and in a test.
export async function dispatch(worker: WorkerDefinition, call: WorkerCall): Promise<unknown> {
  const table = (worker as Record<string, unknown>)[call.kind] as
    | Record<string, (ctx: unknown) => unknown>
    | undefined;
  const handler = table?.[call.name];
  if (typeof handler !== "function")
    throw new DeploError("INTERNAL", `the worker has no ${call.kind} handler "${call.name}"`);
  const out = await handler(call.ctx);
  const spec = (key: string) => worker.routes?.[key]?.spec;
  if (call.kind === "routes" && !("wait" in (out as Response | WaitFor)))
    return conforms(spec(call.name), out as Response, call.name);
  if (call.kind === "continuations" && call.route)
    return conforms(spec(call.route), out as Response, call.route);
  return out;
}
