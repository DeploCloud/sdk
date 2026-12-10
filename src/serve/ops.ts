import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Caller, createHost, type Host } from "../host/host.js";
import { createInbound, type Inbound } from "../host/http.js";
import { postgresHostStore, type Sql } from "../host/postgres.js";
import type { Profile } from "../host/registry.js";
import { quickjsRuntime } from "../host/runtime/quickjs.js";
import { sealer } from "../host/seal.js";
import { asset, frameDocument, initFor, landing, navigation } from "../host/shell.js";
import type { Core } from "../host/types.js";
import type { Brand, Theme } from "../ui/index.js";
import { DeploError } from "../v1/errors.js";
import type { EventName } from "../v1/events.js";
import type { SlotName } from "../v1/slots.js";
import { deploEngine, ENGINE_DDL } from "./engine/index.js";
import { deploGraphql, deploMcp } from "./graphql.js";

export interface ServeConfig {
  deploUrl: string;
  deploToken: string;
  databaseUrl: string;
  secret: string;
  publicUrl: string;
  brand: Brand;
  contract: string;
  trustedKeys: string[];
  profile: string | null;
  packages: string | null;
  extraAddresses: Record<string, string[]>;
  privateAllowed: string[];
  // The panel's own networks, as CIDRs: no extension reaches them, opt-in or not.
  denied: string[];
}

const need = (k: string) =>
  process.env[k] ||
  (() => {
    throw new Error(`${k} is not set`);
  })();

export function configFromEnv(): ServeConfig {
  const secret = need("EXT_SECRET");
  if (secret.length < 16) throw new Error("EXT_SECRET needs 16 characters or more");
  const list = (k: string) =>
    (process.env[k] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return {
    deploUrl: need("DEPLO_URL").replace(/\/$/, ""),
    deploToken: need("DEPLO_TOKEN"),
    databaseUrl: need("EXT_DATABASE_URL"),
    secret,
    publicUrl: need("EXT_PUBLIC_URL").replace(/\/$/, ""),
    brand: { name: process.env.EXT_BRAND || "Deplo", logoUrl: process.env.EXT_BRAND_LOGO || null },
    contract: process.env.EXT_CONTRACT || "0.10.0",
    trustedKeys: list("EXT_TRUSTED_KEYS"),
    profile: process.env.EXT_PROFILE || null,
    packages: process.env.EXT_PACKAGES || null,
    extraAddresses: JSON.parse(process.env.EXT_EXTRA_ADDRESSES || "{}"),
    privateAllowed: list("EXT_PRIVATE_OK"),
    denied: list("EXT_DENIED_CIDRS").map((c) =>
      /^[0-9a-f.:]+\/\d{1,3}$/i.test(c)
        ? c
        : (() => {
            throw new Error(`EXT_DENIED_CIDRS: ${c} is not a CIDR`);
          })(),
    ),
  };
}

const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

// The Extension Host beside a real Deplo: Postgres, the engine, the profile's packages.
export async function hostOps(c: ServeConfig, sql: Sql) {
  for (const s of ENGINE_DDL.split(";").filter((x) => x.trim())) await sql.query(s);
  const seal = sealer(c.secret);
  const store = await postgresHostStore(sql, seal);
  const gql = deploGraphql(c.deploUrl, c.deploToken);
  const engine = deploEngine({
    gql,
    publicGql: deploGraphql(c.deploUrl, ""),
    mcp: deploMcp(c.deploUrl, c.deploToken),
    sql,
    deploUrl: c.deploUrl,
    publicUrl: c.publicUrl,
    brand: c.brand.name,
    extraAddresses: c.extraAddresses,
    async ownPermission(name) {
      for (const i of await host.registry.list()) {
        const p = i.manifest.user_permissions?.find((u) => u.name === name);
        if (p) return p;
      }
      return null;
    },
  });
  const host = createHost({
    core: engine.core,
    store,
    runtime: quickjsRuntime(),
    sealer: seal,
    deploVersion: c.contract,
    trustedKeys: c.trustedKeys,
    egress: { privateAllowed: c.privateAllowed, denied: c.denied },
  });
  if (c.profile && c.packages) {
    const profile = JSON.parse(readFileSync(c.profile, "utf8")) as Profile;
    const dir = c.packages;
    const zips = readdirSync(dir)
      .filter((f) => f.endsWith(".depx"))
      .map((f) => new Uint8Array(readFileSync(join(dir, f))));
    await host.preinstall(profile, zips);
  }
  return opsFor(host, engine, c);
}

export interface Engine {
  core: Core;
  outbox(): Promise<unknown[]>;
  activate(token: string, password: string): Promise<void>;
  signInByLink(token: string): Promise<unknown>;
  sessions: {
    get(sid: string): Promise<unknown>;
    put(sid: string, s: { exp: number }): Promise<void>;
    del(sid: string): Promise<void>;
  };
  sweep(): Promise<string[]>;
  // Events read from Deplo since the last tick, for the host to deliver.
  watch(): Promise<{ event: EventName; payload: unknown }[]>;
}

// Every host-side operation the front asks for, as plain JSON in and out: the IPC surface.
export function opsFor(host: Host, engine: Engine, c: Pick<ServeConfig, "brand" | "publicUrl">) {
  const inbound = createInbound(host);
  return {
    can: (userId: string, permission: string, teamId: string | null) =>
      host.core.can(userId, permission, teamId),
    async nav(area: "team" | "instance", userId: string, teamId: string | null) {
      const entries = await navigation(host, area, userId, teamId);
      const withEntry = await Promise.all(
        entries.map(async (e) => ({
          ...e,
          entry: (await host.registry.get(e.slug))?.manifest.ui?.entry ?? null,
        })),
      );
      return { entries: withEntry, landing: await landing(host, userId) };
    },
    // The Shell's own App list, which the panel draws without any extension.
    apps: (teamId: string) =>
      engine.core.run(
        "apps.list",
        {},
        {
          extension: { slug: "", installationId: "" },
          userId: null,
          capability: "view",
          teamId,
          runId: "",
        },
      ) as Promise<{ id: string; name: string; status: string; url: string | null }[]>,
    init: (slug: string, path: string, caller: Caller & { locale: string }, theme: Theme) =>
      initFor(host, slug, path, caller, { theme, brand: c.brand }),
    call: (slug: string, fn: string, input: unknown, caller: Caller) =>
      host.call(slug, fn, input, caller),
    slot: (
      slot: SlotName,
      place: { teamId: string; appId?: string; serverId?: string },
      caller: Caller,
    ) => host.slot(slot, place, caller),
    destination: (slug: string, purpose: string, url: string) =>
      host.registry.approve(slug, purpose, url),
    frame: (slug: string) => frameDocument(host, slug, `${c.publicUrl}/ext/${slug}/`),
    async asset(slug: string, path: string) {
      const a = await asset(host, slug, path, c.publicUrl);
      return { body: Buffer.from(a.body).toString("base64"), headers: a.headers };
    },
    inbound: (slug: string, req: Inbound) => inbound(slug, req),
    list: () => host.registry.list(),
    install: (zip: string) => host.install(b64(zip)),
    update: (zip: string) => host.update(b64(zip)),
    confirm: (slug: string) => host.confirm(slug),
    uninstall: (slug: string) => host.uninstall(slug),
    settings: (slug: string) => host.registry.describeSettings(slug),
    writeSettings: (slug: string, values: Record<string, string | null>) =>
      host.registry.writeSettings(slug, values),
    setTeams: (slug: string, teams: "all" | string[]) => host.registry.setTeams(slug, teams),
    breaker: (slug: string) => host.breaker(slug),
    resetBreaker: (slug: string) => host.resetBreaker(slug),
    runs: (slug?: string, limit = 50) => host.log.runs({ ...(slug ? { slug } : {}), limit }),
    decisions: (runId: string) => host.log.decisions(runId),
    emit: (event: EventName, payload: unknown) => host.emit(event, payload),
    outbox: () => engine.outbox(),
    activate: (token: string, password: string) => engine.activate(token, password),
    signInByLink: (token: string) => engine.signInByLink(token),
    sessionGet: (sid: string) => engine.sessions.get(sid),
    sessionPut: (sid: string, s: { exp: number }) => engine.sessions.put(sid, s),
    sessionDel: (sid: string) => engine.sessions.del(sid),
    async tick() {
      const t = await host.tick();
      const events: string[] = [];
      for (const e of await engine.watch().catch(() => [])) {
        const r = await host.emit(e.event, e.payload).catch(() => null);
        events.push(`${e.event}${r ? `:${r.delivered.length}` : ":failed"}`);
      }
      return { ...t, deleted: await engine.sweep(), events };
    },
  };
}

export type HostOps = ReturnType<typeof opsFor>;
export const NOT_AN_OP = (name: string) => new DeploError("NOT_FOUND", `no host operation ${name}`);
