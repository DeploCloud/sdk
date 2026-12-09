import { createHash, createHmac, randomBytes } from "node:crypto";
import type { DbSchema } from "../manifest/db.js";
import { primaryKey } from "../manifest/db.js";
import type { Manifest } from "../manifest/schema.js";
import { parsePermission } from "../v1/catalog.js";
import { DeploError, type ErrorCode, HTTP_STATUS } from "../v1/errors.js";

export { HTTP_STATUS };

import type {
  DbOp,
  FetchRequest,
  FetchResponse,
  InstanceInfo,
  JobState,
  Ops,
  Row,
  Scalar,
  Select,
  Where,
} from "../v1/types.js";
import {
  ACTION_TIMEOUT_MS,
  type ContinuationContext,
  MAX_BODY_BYTES,
  MAX_INVOCATION_MS,
  type RequestContext,
  type Response,
  ROUTE_RATE_PER_MINUTE,
  type RouteSpec,
  type WaitFor,
  type WorkerDefinition,
} from "../worker/index.js";

type Action = (input: never) => unknown;

export interface TestHostOptions {
  manifest: Manifest;
  db?: DbSchema | null;
  settings?: Record<string, string | null>;
  // Stubs for Deplo's actions; an action without a stub answers UNAVAILABLE.
  actions?: Record<string, Action>;
  fetch?: (req: FetchRequest) => FetchResponse | Promise<FetchResponse>;
  messages?: Record<string, Record<string, string>>;
  instance?: Partial<InstanceInfo>;
  // How often a held request re-reads its job.
  pollMs?: number;
  // Deplo's limits, shorter for a test.
  limits?: { actionMs?: number; invocationMs?: number; perMinute?: number };
}

const DEFAULT_IP = "203.0.113.1";

async function deadline<T>(work: () => T | Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeploError("TIMEOUT", `${what} took over ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(work), late]);
  } finally {
    clearTimeout(timer);
  }
}

const fail = (code: ErrorCode, message: string): never => {
  throw new DeploError(code, message);
};

// An answer its spec does not describe fails here, so openapi.json cannot drift from the code.
function conforms(spec: RouteSpec | undefined, out: Response, what: string): Response {
  if (!spec || out.status >= 400) return out;
  if (!(out.status in spec.responses))
    fail("INTERNAL", `${what} answered ${out.status}, not in its spec`);
  const r = spec.responses[out.status]?.safeParse(out.body);
  if (r && !r.success)
    fail(
      "INTERNAL",
      `${what} answered a body its spec does not describe: ${r.error.issues
        .map((i) => `${["body", ...i.path].join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  return out;
}

const SEALED = "sealed:";
const MAX_LIMIT = 200;

function matches(row: Row, where: Where<Row> | undefined): boolean {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (k === "or") {
      if (!(cond as Where<Row>[]).some((w) => matches(row, w))) return false;
      continue;
    }
    const v = row[k] ?? null;
    if (cond === null || typeof cond !== "object") {
      if (v !== cond) return false;
      continue;
    }
    const o = cond as Ops<Scalar>;
    const cmp = (x: Scalar) => (v === null || x === null ? Number.NaN : v < x ? -1 : v > x ? 1 : 0);
    if ("ne" in o && v === o.ne) return false;
    if (o.in && !o.in.includes(v)) return false;
    if (o.gt !== undefined && !(cmp(o.gt) > 0)) return false;
    if (o.gte !== undefined && !(cmp(o.gte) >= 0)) return false;
    if (o.lt !== undefined && !(cmp(o.lt) < 0)) return false;
    if (o.lte !== undefined && !(cmp(o.lte) <= 0)) return false;
    if (
      o.contains !== undefined &&
      !String(v ?? "")
        .toLowerCase()
        .includes(o.contains.toLowerCase())
    )
      return false;
  }
  return true;
}

// ext_<slug> in memory, with the same rules Deplo enforces: columns, types, uniqueness, sealing.
function memoryDb(schema: DbSchema | null | undefined) {
  const tables = new Map<string, Row[]>(
    Object.keys(schema?.tables ?? {}).map((t) => [t, [] as Row[]]),
  );
  const def = (t: string) => schema?.tables[t] ?? fail("NOT_FOUND", `no table "${t}"`);

  const check = (t: string, row: Row): Row => {
    const cols = def(t).columns;
    const out: Row = {};
    for (const k of Object.keys(row)) if (!cols[k]) fail("BAD_INPUT", `${t}: no column "${k}"`);
    for (const [k, c] of Object.entries(cols)) {
      const v = row[k] === undefined ? (c.default ?? null) : row[k];
      if (v === null && !c.nullable) fail("BAD_INPUT", `${t}.${k} is required`);
      const want = {
        text: "string",
        secret: "string",
        timestamp: "string",
        integer: "number",
        boolean: "boolean",
      }[c.type];
      if (v !== null && typeof v !== want) fail("BAD_INPUT", `${t}.${k} must be a ${c.type}`);
      if (c.type === "integer" && v !== null && !Number.isInteger(v))
        fail("BAD_INPUT", `${t}.${k} must be an integer`);
      out[k] =
        c.type === "secret" && v !== null ? SEALED + Buffer.from(String(v)).toString("base64") : v;
    }
    return out;
  };
  const unique = (t: string, rows: Row[]) => {
    const d = def(t);
    const keys = [
      [primaryKey(schema as DbSchema, t) as string],
      ...(d.indexes ?? []).filter((i) => i.unique).map((i) => i.columns),
    ];
    for (const cols of keys) {
      const seen = new Set<string>();
      for (const r of rows) {
        if (cols.some((c) => r[c] === null)) continue;
        const k = JSON.stringify(cols.map((c) => r[c]));
        if (seen.has(k)) fail("CONFLICT", `${t}: duplicate (${cols.join(", ")})`);
        seen.add(k);
      }
    }
  };
  const unseal = (t: string, r: Row): Row => {
    const out = { ...r };
    for (const [k, c] of Object.entries(def(t).columns))
      if (c.type === "secret" && typeof out[k] === "string")
        out[k] = Buffer.from((out[k] as string).slice(SEALED.length), "base64").toString();
    return out;
  };
  const rowsOf = (t: string) => {
    def(t);
    return tables.get(t) as Row[];
  };

  const apply = (state: Map<string, Row[]>, op: DbOp): number => {
    def(op.table);
    const rows = state.get(op.table) ?? [];
    if (op.op === "insert") {
      const next = [...rows, ...op.rows.map((r) => check(op.table, r))];
      unique(op.table, next);
      state.set(op.table, next);
      return op.rows.length;
    }
    let n = 0;
    const next: Row[] = [];
    for (const r of rows) {
      if (!matches(unseal(op.table, r), op.where)) next.push(r);
      else {
        n++;
        if (op.op === "update") next.push(check(op.table, { ...unseal(op.table, r), ...op.set }));
      }
    }
    unique(op.table, next);
    state.set(op.table, next);
    return n;
  };

  return {
    tables,
    select(t: string, q: Select<Row>): Row[] {
      const limit = Math.min(q.limit ?? 50, MAX_LIMIT);
      const found = rowsOf(t)
        .map((r) => unseal(t, r))
        .filter((r) => matches(r, q.where));
      for (const [col, dir] of [...(q.orderBy ?? [])].reverse())
        found.sort((a, b) => {
          const x = a[col] ?? "";
          const y = b[col] ?? "";
          return (x < y ? -1 : x > y ? 1 : 0) * (dir === "desc" ? -1 : 1);
        });
      return found.slice(q.offset ?? 0, (q.offset ?? 0) + limit);
    },
    count: (t: string, where?: Where<Row>) =>
      rowsOf(t).filter((r) => matches(unseal(t, r), where)).length,
    // All or nothing: ops run on a copy that replaces the tables only when every op passed.
    batch(ops: DbOp[]): number[] {
      const copy = new Map(tables);
      const counts = ops.map((op) => apply(copy, op));
      for (const [k, v] of copy) tables.set(k, v);
      return counts;
    },
  };
}

const ROUTE_PARAM = /\{(\w+)\}/g;

function matchRoute(pattern: string, path: string): Record<string, string> | null {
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

export interface Caller {
  user?: { id: string; name: string };
  teamId?: string | null;
  locale?: string;
}

// A stand-in Extension Host for an extension's own tests: no QuickJS, same contract.
export function createTestHost(opts: TestHostOptions) {
  const { manifest } = opts;
  const perms = manifest.permissions.map(parsePermission);
  const has = (name: string) => perms.some((p) => p?.name === name);
  const db = memoryDb(opts.db);
  const approved = new Map<string, Set<string>>();
  const calls: { action: string; input: unknown }[] = [];
  const fetches: FetchRequest[] = [];
  const actionMs = opts.limits?.actionMs ?? ACTION_TIMEOUT_MS;
  const invocationMs = opts.limits?.invocationMs ?? MAX_INVOCATION_MS;
  const perMinute = opts.limits?.perMinute ?? ROUTE_RATE_PER_MINUTE;
  // ponytail: fixed one-minute window per key; Deplo's own limiter is the real one.
  const windows = new Map<string, { at: number; n: number }>();
  const retryAfter = (key: string): number | null => {
    const now = Date.now();
    const w = windows.get(key);
    if (!w || now - w.at >= 60_000) windows.set(key, { at: now, n: 1 });
    else if (w.n >= perMinute) return Math.ceil((w.at + 60_000 - now) / 1000);
    else w.n++;
    return null;
  };

  const allowedUrl = (raw: string) => {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    for (const p of perms) {
      if (p?.name === "net.fetch" && p.arg === url.hostname) return true;
      if (p?.name === "net.fetch.configurable" && opts.settings?.[p.arg as string] === raw)
        return true;
      if (p?.name === "net.fetch.approved" && approved.get(p.arg as string)?.has(url.origin))
        return true;
    }
    return false;
  };

  const host: Record<string, (input: never) => unknown> = {
    "db.select": (i: { table: string } & Select<Row>) => db.select(i.table, i),
    "db.count": (i: { table: string; where?: Where<Row> }) => ({
      count: db.count(i.table, i.where),
    }),
    "db.insert": (i: { table: string; rows: Row[] }) => ({
      count: db.batch([{ op: "insert", ...i }])[0],
    }),
    "db.update": (i: { table: string; where: Where<Row>; set: Row }) => ({
      count: db.batch([{ op: "update", ...i }])[0],
    }),
    "db.delete": (i: { table: string; where: Where<Row> }) => ({
      count: db.batch([{ op: "delete", ...i }])[0],
    }),
    "db.batch": (i: { ops: DbOp[] }) => ({ counts: db.batch(i.ops) }),
    "settings.read": () => ({ ...opts.settings }),
    "net.fetch": async (req: FetchRequest) => {
      if (!allowedUrl(req.url)) fail("FORBIDDEN", `${req.url} is not an allowed destination`);
      fetches.push(req);
      return opts.fetch ? opts.fetch(req) : { status: 200, headers: {}, body: "" };
    },
    "crypto.random": (i: { bytes: number }) => ({
      base64url: randomBytes(i.bytes).toString("base64url"),
    }),
    "crypto.sha256": (i: { data: string }) => ({
      hex: createHash("sha256").update(i.data).digest("hex"),
    }),
    "crypto.hmac": (i: { key: string; data: string }) => ({
      hex: createHmac("sha256", i.key).update(i.data).digest("hex"),
    }),
    "locale.messages": (i: { locale: string }) => ({
      ...opts.messages?.en,
      ...opts.messages?.[i.locale],
    }),
    "instance.info": (): InstanceInfo => ({
      url: "https://deplo.test",
      name: "Deplo",
      locale: "en",
      ...opts.instance,
    }),
  };
  const READS = new Set(["db.select", "db.count"]);
  const storageGate = (action: string) => {
    if (!action.startsWith("db.") || has("storage.write")) return;
    if (!READS.has(action) || !has("storage.read"))
      fail("FORBIDDEN", `${action} needs storage permission in the manifest`);
  };

  const bridge = {
    async call(action: string, input: unknown): Promise<unknown> {
      calls.push({ action, input });
      storageGate(action);
      const own = host[action];
      if (own) return own(input as never);
      if (!manifest.permissions.includes(action))
        fail("FORBIDDEN", `${action} is not in the manifest`);
      const stub = opts.actions?.[action];
      if (!stub) fail("UNAVAILABLE", `no stub for ${action}`);
      return deadline(() => (stub as Action)(input as never), actionMs, action);
    },
  };
  (globalThis as { __deplo?: unknown }).__deplo = bridge;

  async function answer(
    worker: WorkerDefinition,
    ctx: RequestContext,
    out: Response | WaitFor,
  ): Promise<Response> {
    if (!("wait" in out)) return out;
    const { jobId, timeoutMs, continuation, state } = out.wait;
    const cont =
      worker.continuations?.[continuation] ?? fail("INTERNAL", `no continuation "${continuation}"`);
    const until = Date.now() + timeoutMs;
    let job = (await bridge.call("jobs.read", { jobId })) as JobState;
    while (job.status === "running" && Date.now() < until) {
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 5));
      job = (await bridge.call("jobs.read", { jobId })) as JobState;
    }
    const c: ContinuationContext = { request: ctx, job, timedOut: job.status === "running", state };
    return deadline(() => cont(c), invocationMs, continuation);
  }

  return {
    bridge,
    tables: db.tables,
    calls,
    fetches,
    // What the native "Allow <extension> to send to <url>?" dialog records on a yes.
    approve(purpose: string, url: string) {
      if (!perms.some((p) => p?.name === "net.fetch.approved" && p.arg === purpose))
        fail("FORBIDDEN", `no net.fetch.approved: ${purpose} in the manifest`);
      const set = approved.get(purpose) ?? new Set();
      set.add(new URL(url).origin);
      approved.set(purpose, set);
      return { id: `dst_${set.size}`, url };
    },
    async run<T = unknown>(
      worker: WorkerDefinition,
      name: string,
      input: unknown = {},
      caller: Caller = {},
    ): Promise<T> {
      if (!manifest.actions?.[name]) fail("NOT_FOUND", `no function "${name}" in the manifest`);
      const handler = worker.functions?.[name] ?? fail("INTERNAL", `no handler for "${name}"`);
      const ctx = {
        input,
        user: caller.user ?? { id: "usr_test", name: "Test" },
        teamId: caller.teamId ?? null,
        locale: caller.locale ?? "en",
      };
      return (await deadline(() => handler(ctx), invocationMs, name)) as T;
    },
    async schedule(worker: WorkerDefinition, id: string, firedAt = new Date().toISOString()) {
      const handler = worker.onSchedule?.[id] ?? fail("NOT_FOUND", `no schedule "${id}"`);
      return deadline(() => handler({ scheduleId: id, firedAt, locale: "en" }), invocationMs, id);
    },
    // What /api/ext/<slug><path> does: route, bearer, handler, the long wait, errors as JSON.
    async request(
      worker: WorkerDefinition,
      method: string,
      url: string,
      init: { body?: unknown; bearer?: string; headers?: Record<string, string>; ip?: string } = {},
    ): Promise<Response> {
      const u = new URL(url, "https://deplo.test");
      const route = manifest.routes?.find(
        (r) => r.method === method && matchRoute(r.path, u.pathname),
      );
      const error = (code: keyof typeof HTTP_STATUS, message: string): Response => ({
        status: HTTP_STATUS[code],
        body: { error: { code, message } },
      });
      if (!route) return error("NOT_FOUND", `no route ${method} ${u.pathname}`);
      let auth: RequestContext["auth"] = null;
      if (route.auth) {
        const [table, column] = route.auth.bearer.split(".") as [string, string];
        const hash = init.bearer ? createHash("sha256").update(init.bearer).digest("hex") : "";
        const row = hash ? db.select(table, { where: { [column]: hash }, limit: 1 })[0] : undefined;
        if (!row) return error("UNAUTHENTICATED", "missing or unknown key");
        auth = { table, id: String(row[primaryKey(opts.db as DbSchema, table) as string]) };
      }
      // Rate before input, as the Giudice orders them.
      const wait = retryAfter(auth ? `${auth.table}:${auth.id}` : (init.ip ?? DEFAULT_IP));
      if (wait !== null)
        return {
          ...error("RATE_LIMITED", `over ${perMinute} requests a minute`),
          headers: { "retry-after": String(wait) },
        };
      if (JSON.stringify(init.body ?? null).length > MAX_BODY_BYTES)
        return error("BAD_INPUT", `the body is over ${MAX_BODY_BYTES / 1024} KiB`);
      const ctx: RequestContext = {
        method,
        path: u.pathname,
        params: matchRoute(route.path, u.pathname) ?? {},
        query: Object.fromEntries(u.searchParams),
        headers: Object.fromEntries(
          Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
        ),
        body: init.body ?? null,
        auth,
        ip: init.ip ?? DEFAULT_IP,
        receivedAt: new Date().toISOString(),
      };
      const handler = worker.routes?.[`${method} ${route.path}`];
      if (!handler) return error("INTERNAL", `no handler for ${method} ${route.path}`);
      const what = `${method} ${route.path}`;
      try {
        const out = await deadline(() => handler(ctx), invocationMs, what);
        return conforms(handler.spec, await answer(worker, ctx, out), what);
      } catch (e) {
        const d = DeploError.from(e);
        return error(d.code, d.message);
      }
    },
  };
}

export type TestHost = ReturnType<typeof createTestHost>;
