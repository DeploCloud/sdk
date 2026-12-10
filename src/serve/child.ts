import { type ChildProcess, fork } from "node:child_process";
import { DeploError, type ErrorCode } from "../v1/errors.js";
import type { HostOps } from "./ops.js";

type Msg = { id: number; op: string; args: unknown[] };
type Reply =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; code: ErrorCode; message: string }
  | { ready: true };

// The child side: answers each op, and a crash takes only this process down.
export function serveOps(ops: HostOps): void {
  const table = ops as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  process.on("message", async (m: Msg) => {
    const reply = (r: Reply) => process.send?.(r);
    const f = table[m.op];
    try {
      if (!f) throw new DeploError("NOT_FOUND", `no host operation ${m.op}`);
      reply({ id: m.id, ok: true, value: await f(...m.args) });
    } catch (e) {
      const d =
        e instanceof DeploError
          ? e
          : new DeploError("INTERNAL", String((e as Error)?.message ?? e));
      reply({ id: m.id, ok: false, code: d.code, message: d.message });
    }
  });
  process.send?.({ ready: true } satisfies Reply);
}

const WAITS = [1_000, 5_000, 30_000];

// The panel side: the Extension Host in its own process, restarted with growing waits.
export function hostProcess(script: string, args: string[], log = console.error) {
  let child: ChildProcess | null = null;
  let ready: Promise<void> = Promise.resolve();
  let next = 0;
  let crashes = 0;
  let stopping = false;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();

  function spawn() {
    const c = fork(script, args, {
      execPath: process.execPath,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    child = c;
    let up: () => void = () => {};
    ready = new Promise((r) => (up = r));
    c.on("message", (r: Reply) => {
      if ("ready" in r) {
        crashes = 0;
        return up();
      }
      const p = pending.get(r.id);
      pending.delete(r.id);
      if (r.ok) p?.resolve(r.value);
      else p?.reject(new DeploError(r.code, r.message));
    });
    c.on("exit", (code, signal) => {
      child = null;
      up();
      for (const p of pending.values())
        p.reject(new DeploError("UNAVAILABLE", "the extension host restarted"));
      pending.clear();
      if (stopping) return;
      const wait = WAITS[Math.min(crashes++, WAITS.length - 1)] as number;
      log(`extension host exited (${signal ?? code}), restarting in ${wait / 1000}s`);
      setTimeout(spawn, wait);
    });
  }
  spawn();

  const call = async <T>(op: string, ...args: unknown[]): Promise<T> => {
    await ready;
    const c =
      child ??
      (() => {
        throw new DeploError("UNAVAILABLE", "the extension host is restarting");
      })();
    return new Promise<T>((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      c.send({ id, op, args } satisfies Msg);
    });
  };
  return {
    ops: new Proxy({} as HostOps, {
      get:
        (_, op: string) =>
        (...a: unknown[]) =>
          call(op, ...a),
    }),
    stop() {
      stopping = true;
      child?.kill();
    },
    pid: () => child?.pid ?? null,
  };
}
