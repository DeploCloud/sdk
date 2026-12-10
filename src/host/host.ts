import { createHash, createHmac, randomBytes } from "node:crypto";
import { schemaName } from "../manifest/index.js";
import { NEVER_GRANTED, parsePermission } from "../v1/catalog.js";
import { DeploError } from "../v1/errors.js";
import { EVENTS, type EventName } from "../v1/events.js";
import { SENSITIVE_CAPABILITIES } from "../v1/meta.js";
import { SLOTS, type SlotContent, type SlotName } from "../v1/slots.js";
import type { DbOp, FetchRequest, FetchResponse, Row, Select, Where } from "../v1/types.js";
import { ACTION_TIMEOUT_MS, MAX_INVOCATION_MS } from "../worker/index.js";
import { type BreakerState, closedBreaker, isOpen, recordFault } from "./breaker.js";
import { dueMinutes } from "./cron.js";
import { type EgressPolicy, type Fetch, outboundFetch } from "./egress.js";
import { deadline, execute, type HostHandlers, type Invocation, judge } from "./judge.js";
import { createRegistry, type Profile } from "./registry.js";
import { type Runtime, type WorkerCall, WorkerFault } from "./runtime/index.js";
import type { Sealer } from "./seal.js";
import type { Core, HostStore, Installation, Trigger } from "./types.js";

export interface HostOptions {
  core: Core;
  store: HostStore;
  runtime: Runtime;
  sealer: Sealer;
  deploVersion: string;
  // Ed25519 keys whose signature makes a package "verified" (DeploCloud's and the marketplace's).
  trustedKeys?: readonly string[];
  egress?: EgressPolicy;
  fetch?: Fetch;
  // The core's own way out (Deplo: lib/outbound-url.ts); privateAllowed holds the hosts a person opted in.
  outbound?: (req: FetchRequest, privateAllowed: readonly string[]) => Promise<FetchResponse>;
  limits?: { actionMs?: number; invocationMs?: number };
}

export interface Person {
  id: string;
  name: string;
}

export interface Caller {
  user: Person;
  teamId: string | null;
  locale?: string;
}

export interface Session {
  installation: Installation;
  inv: Invocation;
  // Every call of this run goes through the Giudice, the worker's and the host's own.
  bridge: (action: string, input: unknown) => Promise<unknown>;
}

const no = (code: "NOT_FOUND" | "FORBIDDEN" | "UNAVAILABLE" | "BAD_INPUT", m: string): never => {
  throw new DeploError(code, m);
};
const NEVER = new Set<string>(NEVER_GRANTED);
const CRON_LEASE_MS = 90_000;
const PRUNE_EVERY_MS = 86_400_000;

export function createHost(opts: HostOptions) {
  const { core, store, runtime } = opts;
  const registry = createRegistry({
    store,
    sealer: opts.sealer,
    deploVersion: opts.deploVersion,
    trustedKeys: opts.trustedKeys ?? [],
    // ext_<slug>'s DDL is a decision like any other: logged first, or it does not run.
    async beforeDdl(i, _next, prev, by) {
      const run = await store.log.openRun({
        installationId: i.id,
        slug: i.slug,
        teamId: null,
        userId: by,
        trigger: "install",
        mainAction: prev ? "update" : "install",
      });
      await store.log.record({
        runId: run.id,
        teamId: null,
        superficial: false,
        action: "db.migrate",
        capability: "storage.write",
        userPermission: null,
        decision: "allow",
        reason: null,
        target: schemaName(i.slug),
      });
    },
  });
  const egress: EgressPolicy = opts.egress ?? { privateAllowed: [], denied: [] };
  const actionMs = opts.limits?.actionMs ?? ACTION_TIMEOUT_MS;
  const invocationMs = opts.limits?.invocationMs ?? MAX_INVOCATION_MS;
  const loaded = new Set<string>();

  const extOf = (i: Installation) => store.ext(i.slug, i.db);
  const handlers: HostHandlers = {
    "db.select": (q: { table: string } & Select<Row>, inv) =>
      extOf(inv.installation).select(q.table, q),
    "db.count": async (q: { table: string; where?: Where<Row> }, inv) => ({
      count: await extOf(inv.installation).count(q.table, q.where),
    }),
    "db.insert": async (q: { table: string; rows: Row[] }, inv) => ({
      count: (await extOf(inv.installation).batch([{ op: "insert", ...q }]))[0],
    }),
    "db.update": async (q: { table: string; where: Where<Row>; set: Row }, inv) => ({
      count: (await extOf(inv.installation).batch([{ op: "update", ...q }]))[0],
    }),
    "db.delete": async (q: { table: string; where: Where<Row> }, inv) => ({
      count: (await extOf(inv.installation).batch([{ op: "delete", ...q }]))[0],
    }),
    "db.batch": async (q: { ops: DbOp[] }, inv) => ({
      counts: await extOf(inv.installation).batch(q.ops),
    }),
    "settings.read": (_: unknown, inv) => ({ ...inv.settings }),
    "net.fetch": async (req: FetchRequest, inv) => {
      const privateAllowed = [
        ...egress.privateAllowed,
        ...(await registry.privateDestinations(inv.installation.slug)),
      ];
      if (opts.outbound) return opts.outbound(req, privateAllowed);
      return outboundFetch(req, { ...egress, privateAllowed }, opts.fetch);
    },
    "crypto.random": (i: { bytes: number }) => ({
      base64url: randomBytes(Math.min(Math.max(1, i.bytes | 0), 1024)).toString("base64url"),
    }),
    "crypto.sha256": (i: { data: string }) => ({
      hex: createHash("sha256").update(String(i.data)).digest("hex"),
    }),
    "crypto.hmac": (i: { key: string; data: string }) => ({
      hex: createHmac("sha256", String(i.key)).update(String(i.data)).digest("hex"),
    }),
    "locale.messages": (i: { locale: string }, inv) => messages(inv.installation.slug, i.locale),
    "instance.info": () => core.instance(),
  };

  async function messages(slug: string, locale: string): Promise<Record<string, string>> {
    const files = await registry.files(slug);
    const read = (l: string) => {
      const b = files.get(`locales/${l}.json`);
      return b
        ? ((JSON.parse(new TextDecoder().decode(b)) as { messages?: Record<string, string> })
            .messages ?? {})
        : {};
    };
    return { ...read("en"), ...(/^[a-z]{2}(-[A-Z]{2})?$/.test(locale) ? read(locale) : {}) };
  }

  async function overQuota(inv: Invocation): Promise<boolean> {
    return (await extOf(inv.installation).sizeBytes()) > inv.installation.quotaMb * 1024 * 1024;
  }

  async function ensureLoaded(i: Installation): Promise<void> {
    if (loaded.has(i.slug)) return;
    const w = i.manifest.worker ?? no("NOT_FOUND", `${i.manifest.name} has no worker`);
    const code =
      (await registry.files(i.slug)).get(w.entry) ?? no("NOT_FOUND", `${w.entry} is missing`);
    await runtime.load(i.slug, code, { timeoutMs: w.timeoutMs, memoryLimitMb: w.memoryLimitMb });
    loaded.add(i.slug);
  }

  async function unload(slug: string): Promise<void> {
    loaded.delete(slug);
    await runtime.unload(slug);
  }

  const breakerOf = async (slug: string): Promise<BreakerState> =>
    JSON.parse((await store.get(`breaker:${slug}`)) ?? "null") ?? closedBreaker();

  async function fault(i: Installation, e: WorkerFault): Promise<void> {
    const { state, opened } = recordFault(
      await breakerOf(i.slug),
      Date.now(),
      `${e.fault}: ${e.message}`,
    );
    await store.set(`breaker:${i.slug}`, JSON.stringify(state));
    if (!opened) return;
    await unload(i.slug);
    await core
      .alert({
        slug: i.slug,
        title: `${i.manifest.name} is paused`,
        body: `It failed ${e.fault === "memory" ? "on memory" : e.fault === "timeout" ? "on time" : "to run"} too often. It tries again on its own at ${new Date(state.openUntil as number).toISOString()}, or an admin turns it back on.`,
      })
      .catch(() => {});
  }

  interface Start {
    trigger: Trigger;
    mainAction: string;
    teamId: string | null;
    user: { id: string; permission: string } | null;
  }

  // One run: refused while Deplo moves, while the breaker is open, or without its log row.
  async function begin(i: Installation, start: Start): Promise<Session> {
    if (await core.frozen())
      no("UNAVAILABLE", "Deplo is moving to another machine: extensions wait");
    if (i.state !== "active") no("UNAVAILABLE", `${i.manifest.name} is ${i.state}`);
    const b = await breakerOf(i.slug);
    if (isOpen(b, Date.now()))
      no("UNAVAILABLE", `${i.manifest.name} is paused after repeated failures`);
    const run = await store.log
      .openRun({
        installationId: i.id,
        slug: i.slug,
        teamId: start.teamId,
        userId: start.user?.id ?? null,
        trigger: start.trigger,
        mainAction: start.mainAction,
      })
      .catch(() => no("UNAVAILABLE", "the decision log cannot be written, so nothing ran"));
    const inv: Invocation = {
      installation: i,
      run,
      user: start.user,
      approved: await registry.approved(i.slug),
      settings: await registry.settings(i.slug),
    };
    const deps = { core, log: store.log, overQuota };
    const bridge = async (action: string, input: unknown) =>
      execute(await judge(deps, inv, action, input), core, handlers, inv, actionMs);
    return { installation: i, inv, bridge };
  }

  // Runs one handler of the worker inside a run; a crash, a timeout or memory feeds the breaker.
  async function runIn(s: Session, call: WorkerCall): Promise<unknown> {
    const i = s.installation;
    await ensureLoaded(i);
    try {
      return await deadline(
        () => runtime.invoke(i.slug, call, s.bridge),
        invocationMs,
        `${i.slug} ${call.name}`,
      );
    } catch (e) {
      if (e instanceof WorkerFault) await fault(i, e);
      throw e;
    }
  }

  const invoke = async (i: Installation, start: Start, call: WorkerCall) =>
    runIn(await begin(i, start), call);

  async function active(slug: string): Promise<Installation> {
    return (await registry.get(slug)) ?? no("NOT_FOUND", `${slug} is not installed`);
  }
  const onTeam = (i: Installation, teamId: string | null) =>
    i.teams === "all" || !teamId || i.teams.includes(teamId);
  const granted = (i: Installation, name: string, arg: string) =>
    i.manifest.permissions.map(parsePermission).some((p) => p?.name === name && p.arg === arg);

  // The permission of a function, re-read now: a click is the manifest plus the person (ADR-0053 section 3).
  async function permitted(i: Installation, fn: string, caller: Caller): Promise<string> {
    const permission =
      i.manifest.actions?.[fn] ?? no("NOT_FOUND", `${i.manifest.name} has no function "${fn}"`);
    if (NEVER.has(permission)) no("FORBIDDEN", `${permission} is never granted to an extension`);
    if (!onTeam(i, caller.teamId)) no("FORBIDDEN", `${i.manifest.name} is off for this team`);
    if (!(await core.can(caller.user.id, permission, caller.teamId)))
      no("FORBIDDEN", `this needs ${permission}`);
    return permission;
  }

  return {
    registry,
    // Install, update and remove: the worker reloads on the next run.
    // by: the person who pressed the button, named on the install's run.
    async install(zip: Uint8Array, by: string | null = null) {
      return registry.install(zip, "upload", by);
    },
    async update(zip: Uint8Array, by: string | null = null) {
      const i = await registry.update(zip, "upload", by);
      if (!i.pending) await unload(i.slug);
      return i;
    },
    async confirm(slug: string, by: string | null = null) {
      await unload(slug);
      return registry.confirm(slug, by);
    },
    async uninstall(slug: string) {
      await unload(slug);
      await registry.uninstall(slug);
    },
    async preinstall(profile: Profile, packages: Uint8Array[]) {
      const out = await registry.preinstall(profile, packages);
      for (const i of out) await unload(i.slug);
      return out;
    },
    // A click on a page or a slot action.
    async call(slug: string, fn: string, input: unknown, caller: Caller): Promise<unknown> {
      const i = await active(slug);
      const permission = await permitted(i, fn, caller);
      const ctx = {
        input,
        user: caller.user,
        teamId: caller.teamId,
        locale: caller.locale ?? (await core.instance()).locale,
      };
      return invoke(
        i,
        {
          trigger: "ui",
          mainAction: fn,
          teamId: caller.teamId,
          user: { id: caller.user.id, permission },
        },
        { kind: "functions", name: fn, ctx },
      );
    },
    // The extension alone (a request, a continuation): one run, several handlers.
    begin: (i: Installation, trigger: Trigger, mainAction: string) =>
      begin(i, { trigger, mainAction, teamId: null, user: null }),
    runIn,
    // Once a minute from every panel; only the lease holder runs the crons.
    async tick(now = new Date()): Promise<{ fired: string[]; failed: string[] }> {
      const fired: string[] = [];
      const failed: string[] = [];
      if ((await core.frozen()) || !(await store.lease("extensions.cron", CRON_LEASE_MS)))
        return { fired, failed };
      const pruned = Number((await store.get("log:pruned")) ?? 0);
      if (now.getTime() - pruned > PRUNE_EVERY_MS) {
        await store.log.prune(now);
        await store.set("log:pruned", String(now.getTime()));
      }
      const locale = (await core.instance()).locale;
      for (const i of await registry.list()) {
        if (i.state !== "active") continue;
        for (const s of i.manifest.schedules ?? []) {
          const key = `cron:${i.slug}:${s.id}`;
          const last = new Date((await store.get(key)) ?? now.getTime() - 60_000);
          const due = dueMinutes(s.cron, last, now).at(-1);
          if (!due) continue;
          await store.set(key, due.toISOString());
          const ctx = { scheduleId: s.id, firedAt: due.toISOString(), locale };
          await invoke(
            i,
            { trigger: "cron", mainAction: s.id, teamId: null, user: null },
            { kind: "onSchedule", name: s.id, ctx },
          ).then(
            () => fired.push(`${i.slug}:${s.id}`),
            () => failed.push(`${i.slug}:${s.id}`),
          );
        }
      }
      return { fired, failed };
    },
    // Where Deplo's dispatchAlert fires: every subscribed extension hears it, none can stop it.
    async emit(
      event: EventName,
      payload: unknown,
    ): Promise<{ delivered: string[]; failed: string[] }> {
      const parsed =
        EVENTS[event]?.payload.safeParse(payload) ?? no("NOT_FOUND", `no event ${event}`);
      if (!parsed.success) no("BAD_INPUT", `${event}: ${parsed.error.issues[0]?.message}`);
      const data = parsed.data as { teamId?: string };
      const delivered: string[] = [];
      const failed: string[] = [];
      const locale = (await core.instance()).locale;
      for (const i of await registry.list()) {
        if (!granted(i, "events.subscribe", event) || !onTeam(i, data.teamId ?? null)) continue;
        await invoke(
          i,
          { trigger: "event", mainAction: event, teamId: data.teamId ?? null, user: null },
          { kind: "onEvent", name: event, ctx: { event, payload: data, locale } },
        ).then(
          () => delivered.push(i.slug),
          () => failed.push(i.slug),
        );
      }
      return { delivered, failed };
    },
    // What each extension puts in a slot; content that breaks the contract is dropped, never drawn.
    async slot(
      slot: SlotName,
      place: { teamId: string; appId?: string; serverId?: string },
      caller: Caller,
    ) {
      const out: { slug: string; name: string; content: SlotContent }[] = [];
      const locale = caller.locale ?? (await core.instance()).locale;
      for (const i of await registry.list()) {
        if (!granted(i, "ui.slot", slot) || !onTeam(i, place.teamId)) continue;
        const ctx = { slot, ...place, user: caller.user, locale };
        const raw = await invoke(
          i,
          { trigger: "ui", mainAction: slot, teamId: place.teamId, user: null },
          { kind: "slots", name: slot, ctx },
        ).catch(() => null);
        const r = SLOTS[slot].safeParse(raw);
        if (!r.success) continue;
        const content = r.data as SlotContent;
        if (content.kind === "actions") {
          const items = [];
          for (const a of content.items) {
            const permission = i.manifest.actions?.[a.function];
            const on = { teamId: place.teamId, appId: place.appId, serverId: place.serverId };
            if (!permission || !(await core.can(caller.user.id, permission, place.teamId, on)))
              continue;
            items.push({ ...a, sensitive: a.sensitive || SENSITIVE_CAPABILITIES.has(permission) });
          }
          if (!items.length) continue;
          out.push({ slug: i.slug, name: i.manifest.name, content: { kind: "actions", items } });
        } else out.push({ slug: i.slug, name: i.manifest.name, content });
      }
      return out;
    },
    messages,
    async breaker(slug: string) {
      const b = await breakerOf(slug);
      return { ...b, open: isOpen(b, Date.now()) };
    },
    // A person turns it back on at once: the waits start over.
    async resetBreaker(slug: string) {
      await active(slug);
      await store.set(`breaker:${slug}`, JSON.stringify(closedBreaker()));
    },
    log: store.log,
    core,
    store,
  };
}

export type Host = ReturnType<typeof createHost>;
