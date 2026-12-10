import type { WorkerDefinition } from "../../worker/index.js";
import { dispatch, type WorkerCall } from "./dispatch.js";
import { URL, URLSearchParams } from "./url.js";

// Runs inside QuickJS (qjs --std): one JSON line in, one JSON line out. Linked with the worker.
declare const std: {
  in: { getline(): string | null };
  out: { puts(s: string): void; flush(): void };
  err: { puts(s: string): void; flush(): void };
  exit(code: number): never;
};

type Wire =
  | { t: "call"; action: string; input: unknown }
  | { t: "done"; ok: boolean; value?: unknown; error?: unknown };

export function serve(worker: WorkerDefinition): void {
  const out = std.out;
  const send = (m: Wire) => {
    out.puts(`${JSON.stringify(m)}\n`);
    out.flush();
  };
  // stdout is the wire: whatever the extension logs goes to stderr, which the host keeps as logs.
  const log = (...a: unknown[]) => {
    std.err.puts(`${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")}\n`);
    std.err.flush();
  };
  const g = globalThis as Record<string, unknown>;
  g.URL ??= URL;
  g.URLSearchParams ??= URLSearchParams;
  g.console = { log, info: log, warn: log, error: log, debug: log };
  g.print = log;
  g.__deplo = {
    call(action: string, input: unknown): Promise<unknown> {
      send({ t: "call", action, input });
      const r = JSON.parse(
        std.in.getline() ?? '{"ok":false,"error":{"code":"INTERNAL","message":"host gone"}}',
      );
      return r.ok ? Promise.resolve(r.value) : Promise.reject(r.error);
    },
  };
  const loop = async () => {
    for (let line = std.in.getline(); line !== null; line = std.in.getline()) {
      const call = JSON.parse(line) as WorkerCall;
      try {
        send({ t: "done", ok: true, value: await dispatch(worker, call) });
      } catch (e) {
        // Out of memory throws InternalError, or null when even that could not be built: start clean.
        if (
          e === null ||
          (e instanceof Error && e.name === "InternalError" && /out of memory/.test(e.message))
        ) {
          std.err.puts("out of memory\n");
          std.err.flush();
          std.exit(1);
        }
        const x = (e ?? {}) as { code?: unknown; message?: unknown };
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
