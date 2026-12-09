import { createHash } from "node:crypto";
import { primaryKey } from "../manifest/db.js";
import { DeploError, HTTP_STATUS } from "../v1/errors.js";
import type { JobState } from "../v1/types.js";
import {
  MAX_BODY_BYTES,
  MAX_WAIT_MS,
  type RequestContext,
  type Response,
  ROUTE_RATE_PER_MINUTE,
  type WaitFor,
} from "../worker/index.js";
import type { Host } from "./host.js";

export interface Inbound {
  method: string;
  // Path and query under /api/ext/<slug>.
  url: string;
  headers?: Record<string, string>;
  body?: string | null;
  ip: string;
}

const ROUTE_PARAM = /\{(\w+)\}/g;

export function matchRoute(pattern: string, path: string): Record<string, string> | null {
  const names: string[] = [];
  const re = pattern.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(ROUTE_PARAM, (_, n: string) => {
    names.push(n);
    return "([^/]+)";
  });
  const m = new RegExp(`^${re}$`).exec(path);
  return m
    ? Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1] as string)]))
    : null;
}

const error = (
  code: keyof typeof HTTP_STATUS,
  message: string,
  headers?: Record<string, string>,
): Response => ({
  status: HTTP_STATUS[code],
  body: { error: { code, message } },
  ...(headers ? { headers } : {}),
});
const STRIPPED = new Set(["authorization", "cookie", "proxy-authorization"]);

// /api/ext/<slug>/...: the integration key, the rate, the body, the worker, the long wait.
export function createInbound(host: Host, opts: { perMinute?: number; pollMs?: number } = {}) {
  const perMinute = opts.perMinute ?? ROUTE_RATE_PER_MINUTE;
  // ponytail: a window per panel in memory; a shared counter if Deplo runs several panels.
  const windows = new Map<string, { at: number; n: number }>();
  const retryAfter = (key: string): number | null => {
    const now = Date.now();
    const w = windows.get(key);
    if (!w || now - w.at >= 60_000) windows.set(key, { at: now, n: 1 });
    else if (w.n >= perMinute) return Math.ceil((w.at + 60_000 - now) / 1000);
    else w.n++;
    return null;
  };

  return async function handle(slug: string, req: Inbound): Promise<Response> {
    try {
      const i = await host.registry.get(slug);
      if (!i || i.state === "removed") return error("NOT_FOUND", `no extension ${slug}`);
      const u = new URL(req.url, "https://ext.invalid");
      if (req.method === "GET" && u.pathname === "/openapi.json") {
        const doc = (await host.registry.files(slug)).get("openapi.json");
        return doc
          ? { status: 200, body: JSON.parse(new TextDecoder().decode(doc)) }
          : error("NOT_FOUND", `${i.manifest.name} publishes no API`);
      }
      const route = i.manifest.routes?.find(
        (r) => r.method === req.method && matchRoute(r.path, u.pathname),
      );
      if (!route) return error("NOT_FOUND", `no route ${req.method} ${u.pathname}`);
      const headers = Object.fromEntries(
        Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      let auth: RequestContext["auth"] = null;
      if (route.auth) {
        const [table, column] = route.auth.bearer.split(".") as [string, string];
        const key = /^Bearer\s+(\S+)$/i.exec(headers.authorization ?? "")?.[1];
        const hash = key ? createHash("sha256").update(key).digest("hex") : null;
        const row =
          hash && i.db
            ? (
                await host.store
                  .ext(slug, i.db)
                  .select(table, { where: { [column]: hash }, limit: 1 })
              )[0]
            : undefined;
        if (!row || !i.db) return error("UNAUTHENTICATED", "missing or unknown integration key");
        auth = { table, id: String(row[primaryKey(i.db, table) as string]) };
      }
      // Rate before input, as the Giudice orders them.
      const wait = retryAfter(`${slug}:${auth ? `${auth.table}:${auth.id}` : req.ip}`);
      if (wait !== null)
        return error("RATE_LIMITED", `over ${perMinute} requests a minute`, {
          "retry-after": String(wait),
        });
      const raw = req.body ?? "";
      if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES)
        return error("BAD_INPUT", `the body is over ${MAX_BODY_BYTES / 1024} KiB`);
      let body: unknown = null;
      if (raw) {
        try {
          body = JSON.parse(raw);
        } catch {
          return error("BAD_INPUT", "the body is not JSON");
        }
      }
      const ctx: RequestContext = {
        method: req.method,
        path: u.pathname,
        params: matchRoute(route.path, u.pathname) ?? {},
        query: Object.fromEntries(u.searchParams),
        headers: Object.fromEntries(Object.entries(headers).filter(([k]) => !STRIPPED.has(k))),
        body,
        auth,
        ip: req.ip,
        receivedAt: new Date().toISOString(),
      };
      const key = `${route.method} ${route.path}`;
      const s = await host.begin(i, "webhook", key);
      const out = (await host.runIn(s, { kind: "routes", name: key, ctx })) as Response | WaitFor;
      if (!("wait" in out)) return out;
      // The long wait: Deplo holds the request, re-reading the job, then the continuation answers.
      const { jobId, continuation, state } = out.wait;
      const until = Date.now() + Math.min(out.wait.timeoutMs, MAX_WAIT_MS);
      let job = (await s.bridge("jobs.read", { jobId })) as JobState;
      while (job.status === "running" && Date.now() < until) {
        await new Promise((r) =>
          setTimeout(r, Math.min(opts.pollMs ?? 2000, Math.max(until - Date.now(), 0))),
        );
        job = (await s.bridge("jobs.read", { jobId })) as JobState;
      }
      const c = { request: ctx, job, timedOut: job.status === "running", state };
      return (await host.runIn(s, {
        kind: "continuations",
        name: continuation,
        ctx: c,
        route: key,
      })) as Response;
    } catch (e) {
      const d = DeploError.from(e);
      return error(d.code, d.message);
    }
  };
}
