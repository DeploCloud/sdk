import { createHash, createHmac, randomBytes } from "node:crypto";
import { schemaName } from "../manifest/index.js";
import { NEVER_GRANTED, parsePermission } from "../v1/catalog.js";
import { DeploError } from "../v1/errors.js";
import { EVENTS } from "../v1/events.js";
import { SENSITIVE_CAPABILITIES } from "../v1/meta.js";
import { SLOTS } from "../v1/slots.js";
import { ACTION_TIMEOUT_MS, MAX_INVOCATION_MS } from "../worker/index.js";
import { closedBreaker, isOpen, recordFault } from "./breaker.js";
import { dueMinutes } from "./cron.js";
import { outboundFetch } from "./egress.js";
import { deadline, execute, judge } from "./judge.js";
import { createRegistry } from "./registry.js";
import { WorkerFault } from "./runtime/index.js";
const no = (code, m) => {
    throw new DeploError(code, m);
};
const NEVER = new Set(NEVER_GRANTED);
const CRON_LEASE_MS = 90_000;
const PRUNE_EVERY_MS = 86_400_000;
export function createHost(opts) {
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
    const egress = opts.egress ?? { privateAllowed: [], denied: [] };
    const actionMs = opts.limits?.actionMs ?? ACTION_TIMEOUT_MS;
    const invocationMs = opts.limits?.invocationMs ?? MAX_INVOCATION_MS;
    const loaded = new Set();
    const extOf = (i) => store.ext(i.slug, i.db);
    const handlers = {
        "db.select": (q, inv) => extOf(inv.installation).select(q.table, q),
        "db.count": async (q, inv) => ({
            count: await extOf(inv.installation).count(q.table, q.where),
        }),
        "db.insert": async (q, inv) => ({
            count: (await extOf(inv.installation).batch([{ op: "insert", ...q }]))[0],
        }),
        "db.update": async (q, inv) => ({
            count: (await extOf(inv.installation).batch([{ op: "update", ...q }]))[0],
        }),
        "db.delete": async (q, inv) => ({
            count: (await extOf(inv.installation).batch([{ op: "delete", ...q }]))[0],
        }),
        "db.batch": async (q, inv) => ({
            counts: await extOf(inv.installation).batch(q.ops),
        }),
        "settings.read": (_, inv) => ({ ...inv.settings }),
        "net.fetch": async (req, inv) => {
            const privateAllowed = [
                ...egress.privateAllowed,
                ...(await registry.privateDestinations(inv.installation.slug)),
            ];
            if (opts.outbound)
                return opts.outbound(req, privateAllowed);
            return outboundFetch(req, { ...egress, privateAllowed }, opts.fetch);
        },
        "crypto.random": (i) => ({
            base64url: randomBytes(Math.min(Math.max(1, i.bytes | 0), 1024)).toString("base64url"),
        }),
        "crypto.sha256": (i) => ({
            hex: createHash("sha256").update(String(i.data)).digest("hex"),
        }),
        "crypto.hmac": (i) => ({
            hex: createHmac("sha256", String(i.key)).update(String(i.data)).digest("hex"),
        }),
        "locale.messages": (i, inv) => messages(inv.installation.slug, i.locale),
        "instance.info": () => core.instance(),
    };
    async function messages(slug, locale) {
        const files = await registry.files(slug);
        const read = (l) => {
            const b = files.get(`locales/${l}.json`);
            return b
                ? (JSON.parse(new TextDecoder().decode(b))
                    .messages ?? {})
                : {};
        };
        return { ...read("en"), ...(/^[a-z]{2}(-[A-Z]{2})?$/.test(locale) ? read(locale) : {}) };
    }
    async function overQuota(inv) {
        return (await extOf(inv.installation).sizeBytes()) > inv.installation.quotaMb * 1024 * 1024;
    }
    async function ensureLoaded(i) {
        if (loaded.has(i.slug))
            return;
        const w = i.manifest.worker ?? no("NOT_FOUND", `${i.manifest.name} has no worker`);
        const code = (await registry.files(i.slug)).get(w.entry) ?? no("NOT_FOUND", `${w.entry} is missing`);
        await runtime.load(i.slug, code, { timeoutMs: w.timeoutMs, memoryLimitMb: w.memoryLimitMb });
        loaded.add(i.slug);
    }
    async function unload(slug) {
        loaded.delete(slug);
        await runtime.unload(slug);
    }
    const breakerOf = async (slug) => JSON.parse((await store.get(`breaker:${slug}`)) ?? "null") ?? closedBreaker();
    async function fault(i, e) {
        const { state, opened } = recordFault(await breakerOf(i.slug), Date.now(), `${e.fault}: ${e.message}`);
        await store.set(`breaker:${i.slug}`, JSON.stringify(state));
        if (!opened)
            return;
        await unload(i.slug);
        await core
            .alert({
            slug: i.slug,
            title: `${i.manifest.name} is paused`,
            body: `It failed ${e.fault === "memory" ? "on memory" : e.fault === "timeout" ? "on time" : "to run"} too often. It tries again on its own at ${new Date(state.openUntil).toISOString()}, or an admin turns it back on.`,
        })
            .catch(() => { });
    }
    // One run: refused while Deplo moves, while the breaker is open, or without its log row.
    async function begin(i, start) {
        if (await core.frozen())
            no("UNAVAILABLE", "Deplo is moving to another machine: extensions wait");
        if (i.state !== "active")
            no("UNAVAILABLE", `${i.manifest.name} is ${i.state}`);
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
        const inv = {
            installation: i,
            run,
            user: start.user,
            approved: await registry.approved(i.slug),
            settings: await registry.settings(i.slug),
        };
        const deps = { core, log: store.log, overQuota };
        const bridge = async (action, input) => execute(await judge(deps, inv, action, input), core, handlers, inv, actionMs);
        return { installation: i, inv, bridge };
    }
    // Runs one handler of the worker inside a run; a crash, a timeout or memory feeds the breaker.
    async function runIn(s, call) {
        const i = s.installation;
        await ensureLoaded(i);
        try {
            return await deadline(() => runtime.invoke(i.slug, call, s.bridge), invocationMs, `${i.slug} ${call.name}`);
        }
        catch (e) {
            if (e instanceof WorkerFault)
                await fault(i, e);
            throw e;
        }
    }
    const invoke = async (i, start, call) => runIn(await begin(i, start), call);
    async function active(slug) {
        return (await registry.get(slug)) ?? no("NOT_FOUND", `${slug} is not installed`);
    }
    const onTeam = (i, teamId) => i.teams === "all" || !teamId || i.teams.includes(teamId);
    const granted = (i, name, arg) => i.manifest.permissions.map(parsePermission).some((p) => p?.name === name && p.arg === arg);
    // The permission of a function, re-read now: a click is the manifest plus the person (ADR-0053 section 3).
    async function permitted(i, fn, caller) {
        const permission = i.manifest.actions?.[fn] ?? no("NOT_FOUND", `${i.manifest.name} has no function "${fn}"`);
        if (NEVER.has(permission))
            no("FORBIDDEN", `${permission} is never granted to an extension`);
        if (!onTeam(i, caller.teamId))
            no("FORBIDDEN", `${i.manifest.name} is off for this team`);
        if (!(await core.can(caller.user.id, permission, caller.teamId)))
            no("FORBIDDEN", `this needs ${permission}`);
        return permission;
    }
    return {
        registry,
        // Install, update and remove: the worker reloads on the next run.
        // by: the person who pressed the button, named on the install's run.
        async install(zip, by = null) {
            return registry.install(zip, "upload", by);
        },
        async update(zip, by = null) {
            const i = await registry.update(zip, "upload", by);
            if (!i.pending)
                await unload(i.slug);
            return i;
        },
        async confirm(slug, by = null) {
            await unload(slug);
            return registry.confirm(slug, by);
        },
        async uninstall(slug) {
            await unload(slug);
            await registry.uninstall(slug);
        },
        async preinstall(profile, packages) {
            const out = await registry.preinstall(profile, packages);
            for (const i of out)
                await unload(i.slug);
            return out;
        },
        // A click on a page or a slot action.
        async call(slug, fn, input, caller) {
            const i = await active(slug);
            const permission = await permitted(i, fn, caller);
            const ctx = {
                input,
                user: caller.user,
                teamId: caller.teamId,
                locale: caller.locale ?? (await core.instance()).locale,
            };
            return invoke(i, {
                trigger: "ui",
                mainAction: fn,
                teamId: caller.teamId,
                user: { id: caller.user.id, permission },
            }, { kind: "functions", name: fn, ctx });
        },
        // The extension alone (a request, a continuation): one run, several handlers.
        begin: (i, trigger, mainAction) => begin(i, { trigger, mainAction, teamId: null, user: null }),
        runIn,
        // Once a minute from every panel; only the lease holder runs the crons.
        async tick(now = new Date()) {
            const fired = [];
            const failed = [];
            if ((await core.frozen()) || !(await store.lease("extensions.cron", CRON_LEASE_MS)))
                return { fired, failed };
            const pruned = Number((await store.get("log:pruned")) ?? 0);
            if (now.getTime() - pruned > PRUNE_EVERY_MS) {
                await store.log.prune(now);
                await store.set("log:pruned", String(now.getTime()));
            }
            const locale = (await core.instance()).locale;
            for (const i of await registry.list()) {
                if (i.state !== "active")
                    continue;
                for (const s of i.manifest.schedules ?? []) {
                    const key = `cron:${i.slug}:${s.id}`;
                    const last = new Date((await store.get(key)) ?? now.getTime() - 60_000);
                    const due = dueMinutes(s.cron, last, now).at(-1);
                    if (!due)
                        continue;
                    await store.set(key, due.toISOString());
                    const ctx = { scheduleId: s.id, firedAt: due.toISOString(), locale };
                    await invoke(i, { trigger: "cron", mainAction: s.id, teamId: null, user: null }, { kind: "onSchedule", name: s.id, ctx }).then(() => fired.push(`${i.slug}:${s.id}`), () => failed.push(`${i.slug}:${s.id}`));
                }
            }
            return { fired, failed };
        },
        // Where Deplo's dispatchAlert fires: every subscribed extension hears it, none can stop it.
        async emit(event, payload) {
            const parsed = EVENTS[event]?.payload.safeParse(payload) ?? no("NOT_FOUND", `no event ${event}`);
            if (!parsed.success)
                no("BAD_INPUT", `${event}: ${parsed.error.issues[0]?.message}`);
            const data = parsed.data;
            const delivered = [];
            const failed = [];
            const locale = (await core.instance()).locale;
            for (const i of await registry.list()) {
                if (!granted(i, "events.subscribe", event) || !onTeam(i, data.teamId ?? null))
                    continue;
                await invoke(i, { trigger: "event", mainAction: event, teamId: data.teamId ?? null, user: null }, { kind: "onEvent", name: event, ctx: { event, payload: data, locale } }).then(() => delivered.push(i.slug), () => failed.push(i.slug));
            }
            return { delivered, failed };
        },
        // What each extension puts in a slot; content that breaks the contract is dropped, never drawn.
        async slot(slot, place, caller) {
            const out = [];
            const locale = caller.locale ?? (await core.instance()).locale;
            for (const i of await registry.list()) {
                if (!granted(i, "ui.slot", slot) || !onTeam(i, place.teamId))
                    continue;
                const ctx = { slot, ...place, user: caller.user, locale };
                const raw = await invoke(i, { trigger: "ui", mainAction: slot, teamId: place.teamId, user: null }, { kind: "slots", name: slot, ctx }).catch(() => null);
                const r = SLOTS[slot].safeParse(raw);
                if (!r.success)
                    continue;
                const content = r.data;
                if (content.kind === "actions") {
                    const items = [];
                    for (const a of content.items) {
                        const permission = i.manifest.actions?.[a.function];
                        const on = { teamId: place.teamId, appId: place.appId, serverId: place.serverId };
                        if (!permission || !(await core.can(caller.user.id, permission, place.teamId, on)))
                            continue;
                        items.push({ ...a, sensitive: a.sensitive || SENSITIVE_CAPABILITIES.has(permission) });
                    }
                    if (!items.length)
                        continue;
                    out.push({ slug: i.slug, name: i.manifest.name, content: { kind: "actions", items } });
                }
                else
                    out.push({ slug: i.slug, name: i.manifest.name, content });
            }
            return out;
        },
        messages,
        async breaker(slug) {
            const b = await breakerOf(slug);
            return { ...b, open: isOpen(b, Date.now()) };
        },
        // A person turns it back on at once: the waits start over.
        async resetBreaker(slug) {
            await active(slug);
            await store.set(`breaker:${slug}`, JSON.stringify(closedBreaker()));
        },
        log: store.log,
        core,
        store,
    };
}
