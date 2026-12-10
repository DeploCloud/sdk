import { AsyncLocalStorage } from "node:async_hooks";
import { DeploError } from "../../v1/errors.js";
import { dispatch } from "./dispatch.js";
// A crash, a timeout or memory: what the breaker counts. A DeploError the worker throws is not one.
export class WorkerFault extends DeploError {
    fault;
    constructor(fault, message) {
        const code = fault === "timeout" ? "TIMEOUT" : "INTERNAL";
        super(code, message);
        this.fault = fault;
    }
}
const als = new AsyncLocalStorage();
let ambient = null;
const global = {
    call(action, input) {
        const b = als.getStore() ?? ambient;
        if (!b)
            throw new Error("No Deplo bridge: this code runs only inside the Extension Host");
        return b(action, input);
    },
};
// For tests: the worker module runs in this process, with the same dispatch QuickJS runs.
// outside: the bridge for code a test calls outside any run (the latest runtime's wins).
export function inProcessRuntime(workers, outside) {
    globalThis.__deplo = global;
    if (outside)
        ambient = outside;
    return {
        async load() { },
        async invoke(slug, call, bridge) {
            const w = workers[slug];
            if (!w)
                throw new WorkerFault("crash", `no worker loaded for ${slug}`);
            return als.run(bridge, () => dispatch(w, call));
        },
        async unload() { },
    };
}
