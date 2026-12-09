import { AsyncLocalStorage } from "node:async_hooks";
import { DeploError, type ErrorCode } from "../../v1/errors.js";
import type { WorkerDefinition } from "../../worker/index.js";
import { dispatch, type WorkerCall } from "./dispatch.js";

export type { WorkerCall, WorkerKind } from "./dispatch.js";

export type Bridge = (action: string, input: unknown) => Promise<unknown>;

export interface WorkerLimits {
  // The worker's own code only; waiting on Deplo is not counted.
  timeoutMs: number;
  memoryLimitMb: number;
}

export interface Runtime {
  load(slug: string, code: Uint8Array, limits: WorkerLimits): Promise<void>;
  invoke(slug: string, call: WorkerCall, bridge: Bridge): Promise<unknown>;
  unload(slug: string): Promise<void>;
}

// A crash, a timeout or memory: what the breaker counts. A DeploError the worker throws is not one.
export class WorkerFault extends DeploError {
  readonly fault: "crash" | "timeout" | "memory";
  constructor(fault: WorkerFault["fault"], message: string) {
    const code: ErrorCode = fault === "timeout" ? "TIMEOUT" : "INTERNAL";
    super(code, message);
    this.fault = fault;
  }
}

const als = new AsyncLocalStorage<Bridge>();
let ambient: Bridge | null = null;
const global = {
  call(action: string, input: unknown) {
    const b = als.getStore() ?? ambient;
    if (!b) throw new Error("No Deplo bridge: this code runs only inside the Extension Host");
    return b(action, input);
  },
};

// For tests: the worker module runs in this process, with the same dispatch QuickJS runs.
// outside: the bridge for code a test calls outside any run (the latest runtime's wins).
export function inProcessRuntime(
  workers: Record<string, WorkerDefinition>,
  outside?: Bridge,
): Runtime {
  (globalThis as { __deplo?: unknown }).__deplo = global;
  if (outside) ambient = outside;
  return {
    async load() {},
    async invoke(slug, call, bridge) {
      const w = workers[slug];
      if (!w) throw new WorkerFault("crash", `no worker loaded for ${slug}`);
      return als.run(bridge, () => dispatch(w, call));
    },
    async unload() {},
  };
}
