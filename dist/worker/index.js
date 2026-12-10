import { createClient } from "../v1/client.js";
import { DeploError } from "../v1/errors.js";
export { LOCALES } from "../manifest/locales.js";
export { DeploError, ERROR_CODES, HTTP_STATUS } from "../v1/errors.js";
export { EVENTS } from "../v1/events.js";
export { format, translator } from "../v1/i18n.js";
export { SLOTS } from "../v1/slots.js";
function bridge() {
    const b = globalThis.__deplo;
    if (!b)
        throw new Error("No Deplo bridge: this code runs only inside the Extension Host");
    return b;
}
// Calls go through the bridge lazily, so importing the SDK outside the host does not throw.
export const deplo = createClient((action, input) => bridge().call(action, input));
export const MAX_WAIT_MS = 15 * 60_000;
// worker.timeoutMs counts only the worker's own code; waiting on Deplo counts here instead.
export const ACTION_TIMEOUT_MS = 10_000;
export const MAX_INVOCATION_MS = 60_000;
// Checked by Deplo before the worker wakes: per bearer row, or per address on an open route.
// Ten a second on average: room for a billing's nightly run, not for a runaway loop.
export const ROUTE_RATE_PER_MINUTE = 600;
export const MAX_BODY_BYTES = 256 * 1024;
export function waitFor(jobId, opts) {
    return { wait: { jobId, ...opts, timeoutMs: Math.min(opts.timeoutMs, MAX_WAIT_MS) } };
}
function checked(schema, value, where) {
    if (!schema)
        return value;
    const r = schema.safeParse(value);
    if (r.success)
        return r.data;
    throw new DeploError("BAD_INPUT", r.error.issues.map((i) => `${[where, ...i.path].join(".")}: ${i.message}`).join("; "));
}
// input() checks body and query against the spec; the handler calls it after its own guards.
export function route(spec, handler) {
    const run = (ctx) => handler(ctx, () => ({
        body: checked(spec.body, ctx.body, "body"),
        query: checked(spec.query, ctx.query, "query"),
    }));
    run.spec = spec;
    return run;
}
// The worker module's default export; the host reads the handlers from it.
export function defineWorker(worker) {
    return { ...worker, apiVersion: "v1" };
}
