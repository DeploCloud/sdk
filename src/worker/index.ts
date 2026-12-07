import { createClient, type DeploClient } from "../v1/client.js";

export type { ActionName } from "../v1/catalog.js";
export type { DeploClient } from "../v1/client.js";
export { DeploError, ERROR_CODES, type ErrorCode } from "../v1/errors.js";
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
}

export interface EventContext {
  event: string;
  payload: unknown;
}

// Only a click carries a person; a cron or an event never does.
export interface FunctionContext {
  input: unknown;
  user: { id: string; name: string };
  teamId: string;
}

type Handler<C> = (ctx: C) => unknown | Promise<unknown>;

export interface WorkerDefinition {
  onSchedule?: Record<string, Handler<ScheduleContext>>;
  onEvent?: Record<string, Handler<EventContext>>;
  functions?: Record<string, Handler<FunctionContext>>;
}

// The worker module's default export; the host reads the handlers from it.
export function defineWorker<const W extends WorkerDefinition>(
  worker: W,
): W & { apiVersion: "v1" } {
  return { ...worker, apiVersion: "v1" };
}
