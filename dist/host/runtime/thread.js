import { workerData } from "node:worker_threads";
import { CHUNK, Up, wire } from "./wire.js";
// One QuickJS-NG (WASI) per thread. Our own WASI imports: no files, no network, no environment.
// Both directions go through shared memory: a Bun worker blocked in Atomics.wait can lose a postMessage.
const { module, args, sab } = workerData;
const { ctl, down, up } = wire(sab);
const enc = new TextEncoder();
const ESUCCESS = 0;
const EBADF = 8;
const ENOSYS = 52;
let mem;
const view = () => new DataView(mem.buffer);
const argv = args.map((s) => enc.encode(`${s}\0`));
let pending = new Uint8Array(0);
function send(kind, bytes = new Uint8Array(0)) {
    let i = 0;
    do {
        Atomics.wait(ctl, 2, 1);
        const c = bytes.subarray(i, i + CHUNK);
        up.set(c);
        Atomics.store(ctl, 4, c.length);
        Atomics.store(ctl, 3, kind);
        Atomics.store(ctl, 2, 1);
        Atomics.notify(ctl, 2);
        i += CHUNK;
    } while (i < bytes.length);
}
function iovecs(iovs, n) {
    const d = view();
    return Array.from({ length: n }, (_, i) => [
        d.getUint32(iovs + i * 8, true),
        d.getUint32(iovs + i * 8 + 4, true),
    ]);
}
const wasi = {
    args_sizes_get(pc, ps) {
        view().setUint32(pc, argv.length, true);
        view().setUint32(ps, argv.reduce((a, b) => a + b.length, 0), true);
        return ESUCCESS;
    },
    args_get(pp, pb) {
        const d = view();
        const m = new Uint8Array(mem.buffer);
        let p = pp;
        let b = pb;
        for (const a of argv) {
            d.setUint32(p, b, true);
            m.set(a, b);
            p += 4;
            b += a.length;
        }
        return ESUCCESS;
    },
    environ_sizes_get(pc, ps) {
        view().setUint32(pc, 0, true);
        view().setUint32(ps, 0, true);
        return ESUCCESS;
    },
    environ_get: () => ESUCCESS,
    clock_time_get(_id, _prec, p) {
        view().setBigUint64(p, BigInt(Date.now()) * 1000000n, true);
        return ESUCCESS;
    },
    fd_fdstat_get(fd, p) {
        if (fd > 2)
            return EBADF;
        const d = view();
        d.setUint8(p, 2);
        d.setUint16(p + 2, 0, true);
        d.setBigUint64(p + 8, 0xffffffffn, true);
        d.setBigUint64(p + 16, 0xffffffffn, true);
        return ESUCCESS;
    },
    fd_fdstat_set_flags: () => ESUCCESS,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    fd_close: () => ESUCCESS,
    fd_write(fd, iovs, n, pw) {
        let w = 0;
        for (const [p, l] of iovecs(iovs, n)) {
            send(fd === 1 ? Up.Out : Up.Err, new Uint8Array(mem.buffer, p, l));
            w += l;
        }
        view().setUint32(pw, w, true);
        return ESUCCESS;
    },
    fd_read(fd, iovs, n, pr) {
        if (fd !== 0)
            return EBADF;
        if (!pending.length) {
            Atomics.store(ctl, 0, 0);
            send(Up.Want);
            Atomics.wait(ctl, 0, 0);
            pending = down.slice(0, Atomics.load(ctl, 1));
        }
        let r = 0;
        for (const [p, l] of iovecs(iovs, n)) {
            if (!pending.length)
                break;
            const k = Math.min(l, pending.length);
            new Uint8Array(mem.buffer, p, k).set(pending.subarray(0, k));
            pending = pending.subarray(k);
            r += k;
        }
        view().setUint32(pr, r, true);
        return ESUCCESS;
    },
    proc_exit(code) {
        throw new Error(`exit ${code}`);
    },
};
const imports = Object.fromEntries(WebAssembly.Module.imports(module).map((i) => [i.name, wasi[i.name] ?? (() => ENOSYS)]));
const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imports });
mem = instance.exports.memory;
let why = "the worker stopped";
try {
    instance.exports._start();
}
catch (e) {
    why = e.message;
}
send(Up.Exit, enc.encode(why));
