import type { WorkerDefinition } from "../../worker/index.js";
export type WorkerKind = "functions" | "routes" | "continuations" | "onSchedule" | "onEvent" | "slots";
export interface WorkerCall {
    kind: WorkerKind;
    name: string;
    ctx: unknown;
    route?: string;
}
export declare function dispatch(worker: WorkerDefinition, call: WorkerCall): Promise<unknown>;
