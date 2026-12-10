import { dispatch } from "./dispatch.js";
import { URL, URLSearchParams } from "./url.js";
export function serve(worker) {
    const out = std.out;
    const send = (m) => {
        out.puts(`${JSON.stringify(m)}\n`);
        out.flush();
    };
    // stdout is the wire: whatever the extension logs goes to stderr, which the host keeps as logs.
    const log = (...a) => {
        std.err.puts(`${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
        std.err.flush();
    };
    const g = globalThis;
    g.URL ??= URL;
    g.URLSearchParams ??= URLSearchParams;
    g.console = { log, info: log, warn: log, error: log, debug: log };
    g.print = log;
    g.__deplo = {
        call(action, input) {
            send({ t: "call", action, input });
            const r = JSON.parse(std.in.getline() ?? '{"ok":false,"error":{"code":"INTERNAL","message":"host gone"}}');
            return r.ok ? Promise.resolve(r.value) : Promise.reject(r.error);
        },
    };
    const loop = async () => {
        for (let line = std.in.getline(); line !== null; line = std.in.getline()) {
            const call = JSON.parse(line);
            try {
                send({ t: "done", ok: true, value: await dispatch(worker, call) });
            }
            catch (e) {
                // Out of memory throws InternalError, or null when even that could not be built: start clean.
                if (e === null ||
                    (e instanceof Error && e.name === "InternalError" && /out of memory/.test(e.message))) {
                    std.err.puts("out of memory\n");
                    std.err.flush();
                    std.exit(1);
                }
                const x = (e ?? {});
                send({
                    t: "done",
                    ok: false,
                    error: { code: x.code ?? "INTERNAL", message: String(x.message ?? e) },
                });
            }
        }
    };
    void loop();
}
