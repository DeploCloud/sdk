import type { Sql } from "../host/postgres.js";
import { hostProcess, serveOps } from "./child.js";
import { configFromEnv, hostOps } from "./ops.js";
import { front } from "./server.js";

interface BunSql {
  unsafe(text: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  begin<T>(fn: (tx: BunSql) => Promise<T>): Promise<T>;
}
interface BunApi {
  SQL: new (url: string) => BunSql;
  serve(o: {
    port: number;
    hostname: string;
    fetch(
      req: Request,
      server: { requestIP(r: Request): { address: string } | null },
    ): Promise<Response>;
  }): { stop(): void };
}

export const bun = (): BunApi =>
  (globalThis as { Bun?: BunApi }).Bun ??
  (() => {
    throw new Error("deplo-ext serve runs on Bun: bunx deplo-ext serve");
  })();

function bunSql(url: string): Sql {
  const wrap = (db: BunSql): Sql => ({
    query: async (text, params = []) => [...(await db.unsafe(text, params))],
    transaction: (fn) => db.begin((tx) => fn(wrap(tx))),
  });
  return wrap(new (bun().SQL)(url));
}

// The child: the Extension Host with its workers, Postgres and the engine.
export async function runHostChild(): Promise<void> {
  const c = configFromEnv();
  serveOps(await hostOps(c, bunSql(c.databaseUrl)));
}

const MINUTE = 60_000;

export async function runServe(script: string): Promise<string> {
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
  const tick = () =>
    child.ops.tick().then(
      (t) =>
        (t.fired.length || t.failed.length || t.deleted.length || t.events.length) &&
        console.log("tick", JSON.stringify(t)),
      (e: Error) => console.error("tick failed:", e.message),
    );
  setTimeout(
    () => {
      void tick();
      setInterval(tick, MINUTE);
    },
    MINUTE - (Date.now() % MINUTE),
  );
  for (const s of ["SIGINT", "SIGTERM"] as const)
    process.on(s, () => {
      child.stop();
      process.exit(0);
    });
  return `Serving ${c.brand.name} extensions on :${port}, Deplo at ${c.deploUrl}`;
}
