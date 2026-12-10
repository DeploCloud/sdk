import { INSTANCE_ACTIONS, NEVER_GRANTED, parsePermission } from "../v1/catalog.js";
import { DeploError, type ErrorCode } from "../v1/errors.js";
import { ACTION_META, HOST_CALLS, type HostCallName } from "../v1/meta.js";
import { ACTION_SCHEMAS } from "../v1/schemas.js";
import { ACTION_TIMEOUT_MS } from "../worker/index.js";
import type { Badge, Core, DecisionLog, Installation, Run } from "./types.js";

// One call of the worker as the Giudice sees it: whose run, and the person behind it if any.
export interface Invocation {
  installation: Installation;
  run: Run;
  // On a click: the person and the permission of the function they clicked, re-read on every call.
  user: { id: string; permission: string } | null;
  // Origins a person approved under each net.fetch.approved purpose.
  approved: Record<string, string[]>;
  settings: Record<string, string | null>;
}

export interface JudgeDeps {
  core: Core;
  log: DecisionLog;
  // Bytes over the storage quota stop writes (soft quota).
  overQuota(inv: Invocation): Promise<boolean>;
}

const TOKEN = Symbol("judge");

// Only the Giudice builds one: the token is not exported, so no path reaches the Esecutore without it.
export class Decision {
  readonly kind: "core" | "host";
  readonly action: string;
  readonly input: unknown;
  readonly badge: Badge;
  constructor(token: symbol, kind: "core" | "host", action: string, input: unknown, badge: Badge) {
    if (token !== TOKEN) throw new Error("only the Giudice makes a Decision");
    this.kind = kind;
    this.action = action;
    this.input = input;
    this.badge = badge;
  }
}

const NEVER = new Set<string>(NEVER_GRANTED);
const INSTANCE = new Set<string>(INSTANCE_ACTIONS);
const isCore = (n: string): n is keyof typeof ACTION_META => Object.hasOwn(ACTION_META, n);
const isHost = (n: string): n is HostCallName => Object.hasOwn(HOST_CALLS, n);

function field(input: unknown, k: string): string | null {
  const v = (input as Record<string, unknown> | null)?.[k];
  return typeof v === "string" ? v : null;
}
const nested = (input: unknown) => (input as { target?: unknown } | null)?.target ?? input;

// The resource a decision touched, for the log.
function targetOf(action: string, input: unknown): string | null {
  if (action.startsWith("db.")) return field(input, "table");
  if (action === "net.fetch") {
    try {
      return new URL(field(input, "url") ?? "").host;
    } catch {
      return null;
    }
  }
  const t = nested(input);
  for (const k of ["appId", "teamId", "serverId", "userId", "jobId", "address"]) {
    const v = field(t, k) ?? field(input, k);
    if (v) return v;
  }
  return null;
}

// Whether the manifest lets this extension call url: a fixed host, a URL setting, or an approved origin.
export function destinationAllowed(inv: Invocation, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  for (const p of inv.installation.manifest.permissions.map(parsePermission)) {
    if (p?.name === "net.fetch" && p.arg === url.hostname) return true;
    if (p?.name === "net.fetch.configurable") {
      const set = inv.settings[p.arg as string];
      if (set && new URL(set).origin === url.origin) return true;
    }
    if (p?.name === "net.fetch.approved" && inv.approved[p.arg as string]?.includes(url.origin))
      return true;
  }
  return false;
}

// Resolver, then the three filters, then rate and quota, then input: the first no wins.
export async function judge(
  deps: JudgeDeps,
  inv: Invocation,
  name: string,
  input: unknown,
): Promise<Decision> {
  const { manifest } = inv.installation;
  const meta = isCore(name) ? ACTION_META[name] : null;
  const host = isHost(name) ? HOST_CALLS[name] : null;
  let teamId = field(nested(input), "teamId") ?? inv.run.teamId;
  const row = {
    runId: inv.run.id,
    teamId: teamId as string | null,
    action: name,
    capability: meta?.capability ?? null,
    userPermission: inv.user?.permission ?? null,
    target: targetOf(name, input),
  };
  const deny = async (code: ErrorCode, reason: string): Promise<never> => {
    await deps.log.record({ ...row, superficial: false, decision: "deny", reason }).catch(() => {});
    throw new DeploError(code, reason);
  };

  // 1. Resolver, the name alone: an unknown name reads exactly like an undeclared one.
  if (!meta && !host) return deny("FORBIDDEN", `${name} is not in the manifest`);

  // 2. Filters. The catalog: the manifest declares it, and an instance action needs a profile.
  const declared = manifest.permissions.map(parsePermission);
  if (meta) {
    if (!manifest.permissions.includes(name))
      return deny("FORBIDDEN", `${name} is not in the manifest`);
    if (INSTANCE.has(name)) {
      const preinstalled = inv.installation.source === "profile" && inv.installation.verified;
      if (!manifest.profile || !preinstalled)
        return deny(
          "FORBIDDEN",
          `${name} is only for an extension the instance profile preinstalls`,
        );
    }
    if (!meta.alone && !inv.user) return deny("FORBIDDEN", `${name} needs a person behind it`);
  } else if (
    host?.needs.length &&
    !declared.some((p) => p && (host.needs as readonly string[]).includes(p.name))
  )
    return deny("FORBIDDEN", `${name} needs ${host.needs.join(" or ")} in the manifest`);
  if (name === "net.fetch" && !destinationAllowed(inv, field(input, "url") ?? ""))
    return deny("FORBIDDEN", `${field(input, "url")} is not an allowed destination`);
  // The team the action touches is the resource's own, read from Deplo, never the caller's word.
  const named =
    meta && deps.core.target ? await deps.core.target(name, input).catch(() => null) : null;
  if (named?.teamId) teamId = row.teamId = named.teamId;
  if (inv.user && inv.run.teamId && named?.teamId && named.teamId !== inv.run.teamId)
    // Another team's resource does not exist for this run, as lib/data answers it.
    return deny("NOT_FOUND", `${name} names nothing in the team this was opened in`);
  // Teams enabled: an extension switched off for a team never touches what that team owns.
  const teams = inv.installation.teams;
  if (teams !== "all" && teamId && !teams.includes(teamId))
    return deny("FORBIDDEN", `the extension is off for team ${teamId}`);
  // The person: the function's permission, re-read now on what the action names, never one Deplo never grants.
  if (inv.user) {
    if (NEVER.has(inv.user.permission))
      return deny("FORBIDDEN", `${inv.user.permission} is never granted to an extension`);
    if (!(await deps.core.can(inv.user.id, inv.user.permission, inv.run.teamId, named)))
      return deny("FORBIDDEN", `the person no longer holds ${inv.user.permission}`);
  }

  // 3. Rate and quota.
  if (host && !host.read && name.startsWith("db.") && (await deps.overQuota(inv)))
    return deny("RATE_LIMITED", "storage is over its quota: writes are stopped");

  // 4. Input.
  let parsed = input;
  if (meta && name in ACTION_SCHEMAS) {
    const r = ACTION_SCHEMAS[name as keyof typeof ACTION_SCHEMAS].input.safeParse(input ?? {});
    if (!r.success)
      return deny(
        "BAD_INPUT",
        r.error.issues.map((i) => `${["input", ...i.path].join(".")}: ${i.message}`).join("; "),
      );
    parsed = r.data;
  } else if (
    input !== undefined &&
    (typeof input !== "object" || input === null || Array.isArray(input))
  )
    return deny("BAD_INPUT", "input must be an object");

  // 5. The row lands before anything happens; no row, no action.
  try {
    await deps.log.record({
      ...row,
      superficial: (meta?.read ?? host?.read) === true,
      decision: "allow",
      reason: null,
    });
  } catch {
    throw new DeploError("UNAVAILABLE", "the decision log cannot be written, so nothing ran");
  }
  const badge: Badge = {
    extension: { slug: inv.installation.slug, installationId: inv.installation.id },
    userId: inv.user?.id ?? null,
    capability: meta?.capability ?? name,
    teamId,
    runId: inv.run.id,
  };
  return new Decision(TOKEN, meta ? "core" : "host", name, parsed, badge);
}

export async function deadline<T>(
  work: () => T | Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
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

export type HostHandlers = Record<string, (input: never, inv: Invocation) => unknown>;

// The Esecutore acts only on a Decision, as the badge, and checks what the core answers.
export async function execute(
  d: Decision,
  core: Core,
  host: HostHandlers,
  inv: Invocation,
  actionMs = ACTION_TIMEOUT_MS,
): Promise<unknown> {
  if (!(d instanceof Decision)) throw new DeploError("FORBIDDEN", "no Decision");
  if (d.kind === "host") {
    const h = host[d.action];
    if (!h) throw new DeploError("UNAVAILABLE", `${d.action} is not available on this host`);
    return h(d.input as never, inv);
  }
  const out = await deadline(() => core.run(d), actionMs, d.action);
  const schema = ACTION_SCHEMAS[d.action as keyof typeof ACTION_SCHEMAS];
  if (!schema) return out;
  const r = schema.output.safeParse(out);
  if (!r.success)
    throw new DeploError(
      "INTERNAL",
      `Deplo answered ${d.action} outside the v1 contract: ${r.error.issues[0]?.message}`,
    );
  return r.data;
}
