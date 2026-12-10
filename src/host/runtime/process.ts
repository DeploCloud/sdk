import { type ChildProcess, fork } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DeploError, type ErrorCode } from "../../v1/errors.js";
import type { WorkerCall } from "./dispatch.js";
import { type Bridge, type Runtime, WorkerFault, type WorkerLimits } from "./index.js";

type Failure = { code: ErrorCode; message: string; fault?: WorkerFault["fault"] };
type Down =
  | { t: "load"; id: number; slug: string; code: string; limits: WorkerLimits }
  | { t: "invoke"; id: number; slug: string; call: WorkerCall }
  | { t: "unload"; id: number; slug: string }
  | { t: "bridged"; id: number; ok: true; value: unknown }
  | { t: "bridged"; id: number; ok: false; error: Failure };
type Up =
  | { t: "ready" }
  | { t: "done"; id: number; ok: true; value?: unknown }
  | { t: "done"; id: number; ok: false; error: Failure }
  | { t: "bridge"; id: number; invoke: number; action: string; input: unknown };
type Request = Down extends infer D ? (D extends { t: "bridged" } ? never : Omit<D, "id">) : never;

// The Extension Host's own process: QuickJS workers there, the Giudice and lib/data here.
// A source checkout (tests, bun) has only child.ts beside this file.
const built = fileURLToPath(new URL("./child.js", import.meta.url));
export const RUNTIME_CHILD = existsSync(built) ? built : built.replace(/\.js$/, ".ts");
const WAITS = [1_000, 5_000, 30_000];

const failure = (e: unknown): Failure => {
  const d = DeploError.from(e);
  return { code: d.code, message: d.message, ...(e instanceof WorkerFault && { fault: e.fault }) };
};
const fromFailure = (f: Failure) =>
  f.fault ? new WorkerFault(f.fault, f.message) : new DeploError(f.code, f.message);

export interface ProcessRuntimeOptions {
  script?: string;
  execArgv?: string[];
  log?: (message: string) => void;
}

// The panel's side: a Runtime whose workers live in a child process, started again when it dies.
export function processRuntime(
  o: ProcessRuntimeOptions = {},
): Runtime & { stop(): void; pid(): number | null } {
  const log = o.log ?? console.error;
  const loads = new Map<string, { code: string; limits: WorkerLimits }>();
  const pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: unknown): void; bridge?: Bridge }
  >();
  let child: ChildProcess | null = null;
  let ready: Promise<void> = Promise.resolve();
  let next = 0;
  let crashes = 0;
  let stopping = false;
  let restart: ReturnType<typeof setTimeout> | undefined;
  let spawned = false;

  function spawn(): void {
    clearTimeout(restart);
    const replay = spawned;
    spawned = true;
    const c = fork(o.script ?? RUNTIME_CHILD, [], {
      execArgv: o.execArgv ?? [],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    child = c;
    let up: () => void = () => {};
    ready = new Promise((r) => (up = r));
    c.on("message", (m: Up) => {
      if (m.t === "ready") {
        crashes = 0;
        // A restarted host gets every worker it had back before the next call.
        if (replay)
          for (const [slug, l] of loads)
            c.send({ t: "load", id: ++next, slug, ...l } satisfies Down);
        return up();
      }
      if (m.t === "bridge") {
        const bridge = pending.get(m.invoke)?.bridge;
        const reply = (r: { ok: true; value: unknown } | { ok: false; error: Failure }) =>
          c.connected && c.send({ t: "bridged", id: m.id, ...r } satisfies Down);
        if (!bridge) return reply({ ok: false, error: failure(new Error("no call in flight")) });
        bridge(m.action, m.input).then(
          (value) => reply({ ok: true, value }),
          (e) => reply({ ok: false, error: failure(e) }),
        );
        return;
      }
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.ok) p?.resolve(m.value);
      else p?.reject(fromFailure(m.error));
    });
    c.on("exit", (code, signal) => {
      if (child === c) child = null;
      up();
      for (const p of pending.values())
        p.reject(new WorkerFault("crash", "the extension host stopped"));
      pending.clear();
      if (stopping || !loads.size) return;
      const wait = WAITS[Math.min(crashes++, WAITS.length - 1)] as number;
      log(
        `[deplo] extension host exited (${signal ?? code}), starting it again in ${wait / 1000}s`,
      );
      restart = setTimeout(() => !child && !stopping && spawn(), wait);
      restart.unref?.();
    });
  }

  async function send(r: Request, bridge?: Bridge): Promise<unknown> {
    if (stopping) throw new DeploError("UNAVAILABLE", "the extension host is stopped");
    if (!child) spawn();
    await ready;
    const c = child;
    if (!c) throw new WorkerFault("crash", "the extension host stopped");
    return new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject, bridge });
      c.send({ ...r, id } as Down);
    });
  }

  return {
    async load(slug, code, limits) {
      const l = { code: Buffer.from(code).toString("base64"), limits };
      loads.set(slug, l);
      await send({ t: "load", slug, ...l });
    },
    invoke: (slug, call, bridge) => send({ t: "invoke", slug, call }, bridge),
    async unload(slug) {
      loads.delete(slug);
      if (child) await send({ t: "unload", slug });
    },
    stop() {
      stopping = true;
      clearTimeout(restart);
      child?.kill();
    },
    pid: () => child?.pid ?? null,
  };
}

// The child's side: runs the workers and asks the panel for every call they make.
export function serveRuntime(rt: Runtime): void {
  let next = 0;
  const bridges = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
  const send = (m: Up) => process.connected && process.send?.(m);
  process.on("message", async (m: Down) => {
    if (m.t === "bridged") {
      const b = bridges.get(m.id);
      bridges.delete(m.id);
      if (m.ok) b?.resolve(m.value);
      else b?.reject(DeploError.from(m.error));
      return;
    }
    try {
      let value: unknown = null;
      if (m.t === "load") await rt.load(m.slug, Buffer.from(m.code, "base64"), m.limits);
      else if (m.t === "unload") await rt.unload(m.slug);
      else
        value = await rt.invoke(
          m.slug,
          m.call,
          (action, input) =>
            new Promise((resolve, reject) => {
              const id = ++next;
              bridges.set(id, { resolve, reject });
              send({ t: "bridge", id, invoke: m.id, action, input });
            }),
        );
      send({ t: "done", id: m.id, ok: true, value });
    } catch (e) {
      send({ t: "done", id: m.id, ok: false, error: failure(e) });
    }
  });
  // The panel went away: nothing is left to answer to.
  process.on("disconnect", () => process.exit(0));
  send({ t: "ready" });
}
