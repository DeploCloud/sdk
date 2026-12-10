import { type Runtime } from "./index.js";
export declare const RUNTIME_CHILD: string;
export interface ProcessRuntimeOptions {
    script?: string;
    execArgv?: string[];
    log?: (message: string) => void;
}
export declare function processRuntime(o?: ProcessRuntimeOptions): Runtime & {
    stop(): void;
    pid(): number | null;
};
export declare function serveRuntime(rt: Runtime): void;
