import { INSTANCE_ACTIONS, NEVER_GRANTED, parsePermission } from "../v1/catalog.js";
import { DeploError } from "../v1/errors.js";
import { ACTION_META, HOST_CALLS } from "../v1/meta.js";
import { ACTION_SCHEMAS } from "../v1/schemas.js";
import { ACTION_TIMEOUT_MS } from "../worker/index.js";
const TOKEN = Symbol("judge");
// Only the Giudice builds one: the token is not exported, so no path reaches the Esecutore without it.
export class Decision {
    kind;
    action;
    input;
    badge;
    constructor(token, kind, action, input, badge) {
        if (token !== TOKEN)
            throw new Error("only the Giudice makes a Decision");
        this.kind = kind;
        this.action = action;
        this.input = input;
        this.badge = badge;
    }
}
const NEVER = new Set(NEVER_GRANTED);
const INSTANCE = new Set(INSTANCE_ACTIONS);
const isCore = (n) => Object.hasOwn(ACTION_META, n);
const isHost = (n) => Object.hasOwn(HOST_CALLS, n);
function field(input, k) {
    const v = input?.[k];
    return typeof v === "string" ? v : null;
}
const nested = (input) => input?.target ?? input;
// The resource a decision touched, for the log.
function targetOf(action, input) {
    if (action.startsWith("db."))
        return field(input, "table");
    if (action === "net.fetch") {
        try {
            return new URL(field(input, "url") ?? "").host;
        }
        catch {
            return null;
        }
    }
    const t = nested(input);
    for (const k of ["appId", "teamId", "serverId", "userId", "jobId", "address"]) {
        const v = field(t, k) ?? field(input, k);
        if (v)
            return v;
    }
    return null;
}
// Whether the manifest lets this extension call url: a fixed host, a URL setting, or an approved origin.
export function destinationAllowed(inv, raw) {
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return false;
    }
    if (url.protocol !== "https:" || url.username || url.password)
        return false;
    for (const p of inv.installation.manifest.permissions.map(parsePermission)) {
        if (p?.name === "net.fetch" && p.arg === url.hostname)
            return true;
        if (p?.name === "net.fetch.configurable") {
            const set = inv.settings[p.arg];
            if (set && new URL(set).origin === url.origin)
                return true;
        }
        if (p?.name === "net.fetch.approved" && inv.approved[p.arg]?.includes(url.origin))
            return true;
    }
    return false;
}
// Resolver, then the three filters, then rate and quota, then input: the first no wins.
export async function judge(deps, inv, name, input) {
    const { manifest } = inv.installation;
    const meta = isCore(name) ? ACTION_META[name] : null;
    const host = isHost(name) ? HOST_CALLS[name] : null;
    let teamId = field(nested(input), "teamId") ?? inv.run.teamId;
    const row = {
        runId: inv.run.id,
        teamId: teamId,
        action: name,
        capability: meta?.capability ?? null,
        userPermission: inv.user?.permission ?? null,
        target: targetOf(name, input),
    };
    const deny = async (code, reason) => {
        await deps.log.record({ ...row, superficial: false, decision: "deny", reason }).catch(() => { });
        throw new DeploError(code, reason);
    };
    // 1. Resolver, the name alone: an unknown name reads exactly like an undeclared one.
    if (!meta && !host)
        return deny("FORBIDDEN", `${name} is not in the manifest`);
    // 2. Filters. The catalog: the manifest declares it, and an instance action needs a profile.
    const declared = manifest.permissions.map(parsePermission);
    if (meta) {
        if (!manifest.permissions.includes(name))
            return deny("FORBIDDEN", `${name} is not in the manifest`);
        if (INSTANCE.has(name)) {
            const preinstalled = inv.installation.source === "profile" && inv.installation.verified;
            if (!manifest.profile || !preinstalled)
                return deny("FORBIDDEN", `${name} is only for an extension the instance profile preinstalls`);
        }
        if (!meta.alone && !inv.user)
            return deny("FORBIDDEN", `${name} needs a person behind it`);
    }
    else if (host?.needs.length &&
        !declared.some((p) => p && host.needs.includes(p.name)))
        return deny("FORBIDDEN", `${name} needs ${host.needs.join(" or ")} in the manifest`);
    if (name === "net.fetch" && !destinationAllowed(inv, field(input, "url") ?? ""))
        return deny("FORBIDDEN", `${field(input, "url")} is not an allowed destination`);
    // The team the action touches is the resource's own, read from Deplo, never the caller's word.
    const named = meta && deps.core.target ? await deps.core.target(name, input).catch(() => null) : null;
    if (named?.teamId)
        teamId = row.teamId = named.teamId;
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
        const r = ACTION_SCHEMAS[name].input.safeParse(input ?? {});
        if (!r.success)
            return deny("BAD_INPUT", r.error.issues.map((i) => `${["input", ...i.path].join(".")}: ${i.message}`).join("; "));
        parsed = r.data;
    }
    else if (input !== undefined &&
        (typeof input !== "object" || input === null || Array.isArray(input)))
        return deny("BAD_INPUT", "input must be an object");
    // 5. The row lands before anything happens; no row, no action.
    try {
        await deps.log.record({
            ...row,
            superficial: (meta?.read ?? host?.read) === true,
            decision: "allow",
            reason: null,
        });
    }
    catch {
        throw new DeploError("UNAVAILABLE", "the decision log cannot be written, so nothing ran");
    }
    const badge = {
        extension: { slug: inv.installation.slug, installationId: inv.installation.id },
        userId: inv.user?.id ?? null,
        capability: meta?.capability ?? name,
        teamId,
        runId: inv.run.id,
    };
    return new Decision(TOKEN, meta ? "core" : "host", name, parsed, badge);
}
export async function deadline(work, ms, what) {
    let timer;
    const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DeploError("TIMEOUT", `${what} took over ${ms} ms`)), ms);
    });
    try {
        return await Promise.race([Promise.resolve().then(work), late]);
    }
    finally {
        clearTimeout(timer);
    }
}
// The Esecutore acts only on a Decision, as the badge, and checks what the core answers.
export async function execute(d, core, host, inv, actionMs = ACTION_TIMEOUT_MS) {
    if (!(d instanceof Decision))
        throw new DeploError("FORBIDDEN", "no Decision");
    if (d.kind === "host") {
        const h = host[d.action];
        if (!h)
            throw new DeploError("UNAVAILABLE", `${d.action} is not available on this host`);
        return h(d.input, inv);
    }
    const out = await deadline(() => core.run(d), actionMs, d.action);
    const schema = ACTION_SCHEMAS[d.action];
    if (!schema)
        return out;
    const r = schema.output.safeParse(out);
    if (!r.success)
        throw new DeploError("INTERNAL", `Deplo answered ${d.action} outside the v1 contract: ${r.error.issues[0]?.message}`);
    return r.data;
}
