import { fork } from "node:child_process";
import { DeploError } from "../v1/errors.js";
// The child side: answers each op, and a crash takes only this process down.
export function serveOps(ops) {
    const table = ops;
    process.on("message", async (m) => {
        const reply = (r) => process.send?.(r);
        const f = table[m.op];
        try {
            if (!f)
                throw new DeploError("NOT_FOUND", `no host operation ${m.op}`);
            reply({ id: m.id, ok: true, value: await f(...m.args) });
        }
        catch (e) {
            const d = e instanceof DeploError
                ? e
                : new DeploError("INTERNAL", String(e?.message ?? e));
            reply({ id: m.id, ok: false, code: d.code, message: d.message });
        }
    });
    process.send?.({ ready: true });
}
const WAITS = [1_000, 5_000, 30_000];
// The panel side: the Extension Host in its own process, restarted with growing waits.
export function hostProcess(script, args, log = console.error) {
    let child = null;
    let ready = Promise.resolve();
    let next = 0;
    let crashes = 0;
    let stopping = false;
    const pending = new Map();
    function spawn() {
        const c = fork(script, args, {
            execPath: process.execPath,
            stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        child = c;
        let up = () => { };
        ready = new Promise((r) => (up = r));
        c.on("message", (r) => {
            if ("ready" in r) {
                crashes = 0;
                return up();
            }
            const p = pending.get(r.id);
            pending.delete(r.id);
            if (r.ok)
                p?.resolve(r.value);
            else
                p?.reject(new DeploError(r.code, r.message));
        });
        c.on("exit", (code, signal) => {
            child = null;
            up();
            for (const p of pending.values())
                p.reject(new DeploError("UNAVAILABLE", "the extension host restarted"));
            pending.clear();
            if (stopping)
                return;
            const wait = WAITS[Math.min(crashes++, WAITS.length - 1)];
            log(`extension host exited (${signal ?? code}), restarting in ${wait / 1000}s`);
            setTimeout(spawn, wait);
        });
    }
    spawn();
    const call = async (op, ...args) => {
        await ready;
        const c = child ??
            (() => {
                throw new DeploError("UNAVAILABLE", "the extension host is restarting");
            })();
        return new Promise((resolve, reject) => {
            const id = ++next;
            pending.set(id, { resolve: resolve, reject });
            c.send({ id, op, args });
        });
    };
    return {
        ops: new Proxy({}, {
            get: (_, op) => (...a) => call(op, ...a),
        }),
        stop() {
            stopping = true;
            child?.kill();
        },
        pid: () => child?.pid ?? null,
    };
}
