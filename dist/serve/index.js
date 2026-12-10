import { hostProcess, serveOps } from "./child.js";
import { configFromEnv, hostOps } from "./ops.js";
import { front } from "./server.js";
export const bun = () => globalThis.Bun ??
    (() => {
        throw new Error("deplo-ext serve runs on Bun: bunx deplo-ext serve");
    })();
function bunSql(url) {
    const wrap = (db) => ({
        query: async (text, params = []) => [...(await db.unsafe(text, params))],
        transaction: (fn) => db.begin((tx) => fn(wrap(tx))),
    });
    return wrap(new (bun().SQL)(url));
}
// The child: the Extension Host with its workers, Postgres and the engine.
export async function runHostChild() {
    const c = configFromEnv();
    serveOps(await hostOps(c, bunSql(c.databaseUrl)));
}
const MINUTE = 60_000;
export async function runServe(script) {
    const c = configFromEnv();
    const port = Number(process.env.PORT || 4300);
    const child = hostProcess(script, ["__host"]);
    const handle = front({
        ops: child.ops,
        deploUrl: c.deploUrl,
        publicUrl: c.publicUrl,
        secret: c.secret,
        brand: c.brand,
    });
    bun().serve({
        port,
        hostname: process.env.HOST || "::",
        fetch: (req, server) => handle(req, server.requestIP(req)?.address ?? "0.0.0.0"),
    });
    // Crons and the end of a grace period, once a minute, on the minute.
    const tick = () => child.ops.tick().then((t) => (t.fired.length || t.failed.length || t.deleted.length || t.events.length) &&
        console.log("tick", JSON.stringify(t)), (e) => console.error("tick failed:", e.message));
    setTimeout(() => {
        void tick();
        setInterval(tick, MINUTE);
    }, MINUTE - (Date.now() % MINUTE));
    for (const s of ["SIGINT", "SIGTERM"])
        process.on(s, () => {
            child.stop();
            process.exit(0);
        });
    return `Serving ${c.brand.name} extensions on :${port}, Deplo at ${c.deploUrl}`;
}
