import { DeploError } from "../../v1/errors.js";
import type { WorkerDefinition } from "../../worker/index.js";
import { type WorkerCall } from "./dispatch.js";
export type { WorkerCall, WorkerKind } from "./dispatch.js";
export type Bridge = (action: string, input: unknown) => Promise<unknown>;
export interface WorkerLimits {
    timeoutMs: number;
    memoryLimitMb: number;
}
export interface Runtime {
    load(slug: string, code: Uint8Array, limits: WorkerLimits): Promise<void>;
    invoke(slug: string, call: WorkerCall, bridge: Bridge): Promise<unknown>;
    unload(slug: string): Promise<void>;
}
export declare class WorkerFault extends DeploError {
    readonly fault: "crash" | "timeout" | "memory";
    constructor(fault: WorkerFault["fault"], message: string);
}
export declare function inProcessRuntime(workers: Record<string, WorkerDefinition>, outside?: Bridge): Runtime;
