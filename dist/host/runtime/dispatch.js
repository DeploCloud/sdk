import { DeploError } from "../../v1/errors.js";
// An answer its spec does not describe is a 500, so the published openapi.json cannot drift.
function conforms(spec, out, what) {
    if (!spec || out.status >= 400)
        return out;
    if (!(out.status in spec.responses))
        throw new DeploError("INTERNAL", `${what} answered ${out.status}, not in its spec`);
    const r = spec.responses[out.status]?.safeParse(out.body);
    if (r && !r.success)
        throw new DeploError("INTERNAL", `${what} answered a body its spec does not describe: ${r.error.issues
            .map((i) => `${["body", ...i.path].join(".")}: ${i.message}`)
            .join("; ")}`);
    return out;
}
// Runs one handler of the worker; the same code inside QuickJS and in a test.
export async function dispatch(worker, call) {
    const table = worker[call.kind];
    const handler = table?.[call.name];
    if (typeof handler !== "function")
        throw new DeploError("INTERNAL", `the worker has no ${call.kind} handler "${call.name}"`);
    const out = await handler(call.ctx);
    const spec = (key) => worker.routes?.[key]?.spec;
    if (call.kind === "routes" && !("wait" in out))
        return conforms(spec(call.name), out, call.name);
    if (call.kind === "continuations" && call.route)
        return conforms(spec(call.route), out, call.route);
    return out;
}
