import { randomUUID } from "node:crypto";
import { createHost } from "../host/host.js";
import { createInbound } from "../host/http.js";
import { memoryHostStore } from "../host/memory.js";
import { type Bridge, inProcessRuntime, type Runtime } from "../host/runtime/index.js";
import { sealer } from "../host/seal.js";
import type { Core, Installation } from "../host/types.js";
import type { DbSchema } from "../manifest/db.js";
import type { Manifest } from "../manifest/schema.js";
import { writeDepx } from "../package/zip.js";
import { parsePermission } from "../v1/catalog.js";
import { DeploError, HTTP_STATUS } from "../v1/errors.js";
import type { EventName } from "../v1/events.js";
import type { SlotName } from "../v1/slots.js";
import type { FetchRequest, FetchResponse, InstanceInfo } from "../v1/types.js";
import type { Response, WorkerDefinition } from "../worker/index.js";

export { HTTP_STATUS };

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
  // Whether a person holds a permission; everyone holds everything by default.
  can?: (userId: string, permission: string, teamId: string | null) => boolean;
  // How often a held request re-reads its job.
  pollMs?: number;
  // Deplo's limits, shorter for a test.
  limits?: { actionMs?: number; invocationMs?: number; perMinute?: number };
}

const DEFAULT_IP = "203.0.113.1";

export interface Caller {
  user?: { id: string; name: string };
  teamId?: string | null;
  locale?: string;
}

// The real Extension Host (Resolver, Giudice, Esecutore) with the worker in this process.
export function createTestHost(opts: TestHostOptions) {
  const { manifest } = opts;
  const slug = manifest.slug;
  const calls: { action: string; input: unknown }[] = [];
  const fetches: FetchRequest[] = [];
  const workers: Record<string, WorkerDefinition> = {};
  const store = memoryHostStore();
  const seal = sealer("deplo-ext test host");
  const instance: InstanceInfo = {
    url: "https://deplo.test",
    name: "Deplo",
    locale: "en",
    ...opts.instance,
  };

  const core: Core = {
    async run({ action, input }) {
      const stub = opts.actions?.[action];
      if (!stub) throw new DeploError("UNAVAILABLE", `no stub for ${action}`);
      return stub(input as never);
    },
    can: async (u, p, t) => opts.can?.(u, p, t) ?? true,
    instance: async () => instance,
    frozen: async () => false,
    alert: async () => {},
  };
  const stubFetch = async (url: string, init?: RequestInit): Promise<globalThis.Response> => {
    const req: FetchRequest = {
      url: String(url),
      method: (init?.method ?? "GET") as FetchRequest["method"],
      headers: (init?.headers ?? {}) as Record<string, string>,
      ...(typeof init?.body === "string" ? { body: init.body } : {}),
    };
    fetches.push(req);
    const r = opts.fetch ? await opts.fetch(req) : { status: 200, headers: {}, body: "" };
    return new Response([101, 204, 205, 304].includes(r.status) ? null : r.body, {
      status: r.status,
      headers: r.headers,
    });
  };

  let host: ReturnType<typeof createHost>;
  const outside: Bridge = async (action, input) => {
    const s = await host.begin(installation, "ui", "test");
    return s.bridge(action, input);
  };
  const inner = inProcessRuntime(workers, (a, i) => {
    calls.push({ action: a, input: i });
    return outside(a, i);
  });
  const runtime: Runtime = {
    ...inner,
    invoke: (s, c, b) =>
      inner.invoke(s, c, (a, i) => {
        calls.push({ action: a, input: i });
        return b(a, i);
      }),
  };
  host = createHost({
    core,
    store,
    runtime,
    sealer: seal,
    deploVersion: manifest.compat.deploMin,
    fetch: stubFetch,
    egress: { privateAllowed: [], denied: [], resolve: async () => ["203.0.113.10"] },
    limits: opts.limits,
  });
  const inbound = createInbound(host, {
    perMinute: opts.limits?.perMinute,
    pollMs: opts.pollMs ?? 5,
  });

  // Installed as a profile would install it, so instance actions behave as on a hosting instance.
  const installation: Installation = {
    id: `exi_${randomUUID()}`,
    slug,
    version: manifest.version,
    manifest,
    db: opts.db ?? null,
    source: manifest.profile ? "profile" : "upload",
    verified: !!manifest.profile,
    state: "active",
    teams: "all",
    quotaMb: manifest.storage?.quotaMb ?? 25,
    installedAt: new Date().toISOString(),
    pending: null,
  };
  const enc = new TextEncoder();
  const pkg = new Map<string, Uint8Array>([
    ["manifest.json", enc.encode(JSON.stringify(manifest))],
  ]);
  if (manifest.worker) pkg.set(manifest.worker.entry, new Uint8Array());
  for (const [l, m] of Object.entries(opts.messages ?? {}))
    pkg.set(`locales/${l}.json`, enc.encode(JSON.stringify({ messages: m })));
  // Memory writes land before the first await, so the host is ready when this returns.
  void store.set(`inst:${slug}`, JSON.stringify(installation));
  void store.set(`pkg:${slug}`, Buffer.from(writeDepx(pkg)).toString("base64"));
  const kinds = manifest.settings ?? {};
  void store.set(
    `settings:${slug}`,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(opts.settings ?? {}).map(([k, v]) => [
          k,
          v !== null && kinds[k]?.type === "secret" ? seal.seal(v) : v,
        ]),
      ),
    ),
  );
  const ext = store.ext(slug, opts.db ?? null);
  void ext.migrate(opts.db ?? { tables: {} }, null);
  const approvals: Record<string, string[]> = {};

  const use = (worker: WorkerDefinition) => {
    workers[slug] = worker;
  };

  return {
    host,
    bridge: { call: (action: string, input: unknown) => outside(action, input) },
    tables: ext.tables,
    calls,
    fetches,
    // What the native "Allow <extension> to send to <url>?" dialog records on a yes.
    approve(purpose: string, url: string) {
      if (
        !manifest.permissions
          .map(parsePermission)
          .some((p) => p?.name === "net.fetch.approved" && p.arg === purpose)
      )
        throw new DeploError("FORBIDDEN", `no net.fetch.approved: ${purpose} in the manifest`);
      const origin = new URL(url).origin;
      approvals[purpose] = [...new Set([...(approvals[purpose] ?? []), origin])];
      void store.set(`approved:${slug}`, JSON.stringify(approvals));
      return { id: `dst_${approvals[purpose].length}`, url };
    },
    async run<T = unknown>(
      worker: WorkerDefinition,
      name: string,
      input: unknown = {},
      caller: Caller = {},
    ): Promise<T> {
      use(worker);
      return (await host.call(slug, name, input, {
        user: caller.user ?? { id: "usr_test", name: "Test" },
        teamId: caller.teamId ?? null,
        locale: caller.locale ?? "en",
      })) as T;
    },
    async schedule(worker: WorkerDefinition, id: string, firedAt = new Date().toISOString()) {
      use(worker);
      if (!worker.onSchedule?.[id]) throw new DeploError("NOT_FOUND", `no schedule "${id}"`);
      const s = await host.begin(installation, "cron", id);
      return host.runIn(s, {
        kind: "onSchedule",
        name: id,
        ctx: { scheduleId: id, firedAt, locale: instance.locale },
      });
    },
    async emit(worker: WorkerDefinition, event: EventName, payload: unknown) {
      use(worker);
      return host.emit(event, payload);
    },
    async slot(
      worker: WorkerDefinition,
      slot: SlotName,
      place: { teamId: string; appId?: string; serverId?: string },
      caller: Caller = {},
    ) {
      use(worker);
      return host.slot(slot, place, {
        user: caller.user ?? { id: "usr_test", name: "Test" },
        teamId: place.teamId,
        locale: caller.locale ?? "en",
      });
    },
    // What /api/ext/<slug><path> does: route, bearer, rate, body, handler, the long wait.
    async request(
      worker: WorkerDefinition,
      method: string,
      url: string,
      init: { body?: unknown; bearer?: string; headers?: Record<string, string>; ip?: string } = {},
    ): Promise<Response> {
      use(worker);
      return inbound(slug, {
        method,
        url,
        headers: {
          ...init.headers,
          ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
        },
        body: init.body === undefined ? null : JSON.stringify(init.body),
        ip: init.ip ?? DEFAULT_IP,
      });
    },
  };
}

export type TestHost = ReturnType<typeof createTestHost>;
