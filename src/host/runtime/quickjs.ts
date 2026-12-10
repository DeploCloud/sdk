import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { DeploError } from "../../v1/errors.js";
import type { WorkerCall } from "./dispatch.js";
import { type Bridge, type Runtime, WorkerFault, type WorkerLimits } from "./index.js";
import { CHUNK, Up, wire, wireBuffer } from "./wire.js";

// QuickJS-NG v0.18.0, the WASI build its own CI publishes (qjs-wasi.wasm); the binding is ours.
export const QUICKJS_VERSION = "0.18.0";
export const QUICKJS_SHA256 = "2c218412cb8b17e46ee91bea7556ec38f5b9b6bd6312fddd3ceeed14aa71eaaa";

const here = (f: string) => fileURLToPath(new URL(f, import.meta.url));
let wasm: WebAssembly.Module | undefined;
const moduleOnce = () => {
  wasm ??= new WebAssembly.Module(readFileSync(here("./qjs-wasi.wasm")));
  return wasm;
};

// The bootstrap as one script, built with the package; a source checkout bundles it on first use.
let prelude: Promise<string> | undefined;
export function bootstrapPrelude(): Promise<string> {
  prelude ??= existsSync(here("./prelude.js"))
    ? Promise.resolve(readFileSync(here("./prelude.js"), "utf8"))
    : buildPrelude(here("./bootstrap.ts"));
  return prelude;
}

export async function buildPrelude(bootstrap: string): Promise<string> {
  const { build } = await import("rolldown");
  const { output } = await build({
    input: "deplo:prelude",
    platform: "neutral",
    write: false,
    logLevel: "silent",
    transform: { target: "es2020" },
    output: { format: "iife", minify: false },
    plugins: [
      {
        name: "deplo-prelude",
        resolveId: (id) => (id === "deplo:prelude" ? "\0deplo:prelude" : null),
        load: (id) =>
          id === "\0deplo:prelude"
            ? `import { serve } from ${JSON.stringify(bootstrap)}; globalThis.__deploServe = serve;`
            : null,
      },
    ],
  });
  return (output[0] as { code: string }).code;
}

// The package's worker/index.mjs runs as QuickJS's main module: it imports itself for its default export.
export async function linkWorker(code: Uint8Array): Promise<string> {
  const source = new TextDecoder().decode(code);
  return `${await bootstrapPrelude()}\n${source}\n;import __deplo_worker__ from "<cmdline>";\nglobalThis.__deploServe(__deplo_worker__);\n`;
}

interface Job {
  call: WorkerCall;
  bridge: Bridge;
  resolve(v: unknown): void;
  reject(e: unknown): void;
}

class Instance {
  private worker: Worker | null = null;
  private ctl: Int32Array<ArrayBufferLike> = new Int32Array(8);
  private down: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private chunks: Uint8Array[] = [];
  private wanting = false;
  private queue: Job[] = [];
  private job: Job | null = null;
  private spent = 0;
  private resumedAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  readonly logs: string[] = [];

  constructor(
    private script: string,
    private limits: WorkerLimits,
  ) {}

  invoke(call: WorkerCall, bridge: Bridge): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.queue.push({ call, bridge, resolve, reject });
      this.next();
    });
  }

  stop(): void {
    void this.worker?.terminate();
    this.worker = null;
    Atomics.store(this.ctl, 2, -1);
    Atomics.notify(this.ctl, 2);
  }

  private start(): Worker {
    const sab = wireBuffer();
    const { ctl, down, up } = wire(sab);
    const w = new Worker(here("./thread.js"), {
      workerData: {
        module: moduleOnce(),
        sab,
        args: [
          "qjs",
          "--std",
          "--memory-limit",
          String(this.limits.memoryLimitMb * 1024),
          "-m",
          "-e",
          this.script,
        ],
      },
    });
    this.ctl = ctl;
    this.down = down;
    this.chunks = [];
    this.wanting = false;
    w.on(
      "error",
      (e: Error) => this.worker === w && this.fail(new WorkerFault("crash", e.message)),
    );
    void this.pump(w, ctl, up);
    return w;
  }

  // Reads what the thread writes, one record at a time, until this thread is replaced.
  private async pump(w: Worker, ctl: Int32Array, up: Uint8Array): Promise<void> {
    const out = new TextDecoder();
    const err = new TextDecoder();
    let line = "";
    for (;;) {
      const wait = Atomics.waitAsync(ctl, 2, 0);
      if (wait.async) await wait.value;
      if (this.worker !== w) return;
      if (Atomics.load(ctl, 2) !== 1) continue;
      const kind = Atomics.load(ctl, 3) as Up;
      const bytes = up.slice(0, Atomics.load(ctl, 4));
      Atomics.store(ctl, 2, 0);
      Atomics.notify(ctl, 2);
      if (kind === Up.Out) {
        line += out.decode(bytes, { stream: true });
        for (let k = line.indexOf("\n"); k >= 0; k = line.indexOf("\n")) {
          void this.onLine(line.slice(0, k));
          line = line.slice(k + 1);
        }
      } else if (kind === Up.Err) this.keepLog(err.decode(bytes, { stream: true }));
      else if (kind === Up.Want) {
        this.pause();
        this.wanting = true;
        this.flush();
      } else if (kind === Up.Exit) return this.fail(this.faultOf(new TextDecoder().decode(bytes)));
    }
  }

  private keepLog(s: string) {
    this.logs.push(s);
    if (this.logs.length > 200) this.logs.shift();
  }

  private faultOf(exit: string): WorkerFault {
    const last = this.logs.slice(-6).join("");
    if (/out of memory/i.test(last))
      return new WorkerFault("memory", "the worker ran out of memory");
    return new WorkerFault("crash", `the worker stopped: ${last.trim() || exit}`);
  }

  private next(): void {
    if (this.job || !this.queue.length) return;
    this.job = this.queue.shift() as Job;
    this.spent = 0;
    this.worker ??= this.start();
    this.send(this.job.call);
  }

  private send(m: unknown): void {
    const bytes = new TextEncoder().encode(`${JSON.stringify(m)}\n`);
    for (let i = 0; i < bytes.length; i += CHUNK) this.chunks.push(bytes.subarray(i, i + CHUNK));
    this.flush();
  }

  private flush(): void {
    if (!this.wanting || !this.chunks.length) return;
    this.wanting = false;
    const c = this.chunks.shift() as Uint8Array;
    this.down.set(c);
    Atomics.store(this.ctl, 1, c.length);
    Atomics.store(this.ctl, 0, 1);
    Atomics.notify(this.ctl, 0);
    if (this.job) this.resume();
  }

  // Only the worker's own code counts toward timeoutMs: the clock runs while it is not waiting.
  private resume(): void {
    this.resumedAt = Date.now();
    const left = this.limits.timeoutMs - this.spent;
    this.timer = setTimeout(
      () =>
        this.fail(new WorkerFault("timeout", `the worker ran over ${this.limits.timeoutMs} ms`)),
      Math.max(left, 0),
    );
  }

  private pause(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.spent += Date.now() - this.resumedAt;
  }

  private async onLine(line: string): Promise<void> {
    const job = this.job;
    if (!job) return;
    let m: {
      t: string;
      action?: string;
      input?: unknown;
      ok?: boolean;
      value?: unknown;
      error?: unknown;
    };
    try {
      m = JSON.parse(line);
    } catch {
      return this.fail(new WorkerFault("crash", "the worker broke the wire"));
    }
    if (m.t === "call") {
      this.pause();
      try {
        this.send({ ok: true, value: await job.bridge(m.action as string, m.input) });
      } catch (e) {
        const d = DeploError.from(e);
        this.send({ ok: false, error: { code: d.code, message: d.message } });
      }
      return;
    }
    this.pause();
    this.job = null;
    if (m.ok) job.resolve(m.value);
    else job.reject(DeploError.from(m.error));
    this.next();
  }

  private fail(e: WorkerFault): void {
    this.pause();
    this.stop();
    const job = this.job;
    this.job = null;
    job?.reject(e);
    this.next();
  }
}

// The real worker runtime: QuickJS in WebAssembly, one thread per extension, calls in order.
export function quickjsRuntime(): Runtime & { logs(slug: string): string[] } {
  const instances = new Map<string, Instance>();
  return {
    async load(slug, code, limits) {
      instances.get(slug)?.stop();
      instances.set(slug, new Instance(await linkWorker(code), limits));
    },
    invoke(slug, call, bridge) {
      const i = instances.get(slug);
      if (!i) return Promise.reject(new WorkerFault("crash", `no worker loaded for ${slug}`));
      return i.invoke(call, bridge);
    },
    async unload(slug) {
      instances.get(slug)?.stop();
      instances.delete(slug);
    },
    logs: (slug) => instances.get(slug)?.logs ?? [],
  };
}
