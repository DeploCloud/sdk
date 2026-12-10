import { randomUUID } from "node:crypto";
import { createHost } from "../host/host.js";
import { createInbound } from "../host/http.js";
import { memoryHostStore } from "../host/memory.js";
import { inProcessRuntime } from "../host/runtime/index.js";
import { sealer } from "../host/seal.js";
import { writeDepx } from "../package/zip.js";
import { parsePermission } from "../v1/catalog.js";
import { DeploError, HTTP_STATUS } from "../v1/errors.js";
export { HTTP_STATUS };
const DEFAULT_IP = "203.0.113.1";
// The real Extension Host (Resolver, Giudice, Esecutore) with the worker in this process.
export function createTestHost(opts) {
    const { manifest } = opts;
    const slug = manifest.slug;
    const calls = [];
    const fetches = [];
    const workers = {};
    const store = memoryHostStore();
    const seal = sealer("deplo-ext test host");
    const instance = {
        url: "https://deplo.test",
        name: "Deplo",
        locale: "en",
        ...opts.instance,
    };
    const core = {
        async run({ action, input }) {
            const stub = opts.actions?.[action];
            if (!stub)
                throw new DeploError("UNAVAILABLE", `no stub for ${action}`);
            return stub(input);
        },
        can: async (u, p, t) => opts.can?.(u, p, t) ?? true,
        instance: async () => instance,
        frozen: async () => false,
        alert: async () => { },
    };
    const stubFetch = async (url, init) => {
        const req = {
            url: String(url),
            method: (init?.method ?? "GET"),
            headers: (init?.headers ?? {}),
            ...(typeof init?.body === "string" ? { body: init.body } : {}),
        };
        fetches.push(req);
        const r = opts.fetch ? await opts.fetch(req) : { status: 200, headers: {}, body: "" };
        return new Response([101, 204, 205, 304].includes(r.status) ? null : r.body, {
            status: r.status,
            headers: r.headers,
        });
    };
    let host;
    const outside = async (action, input) => {
        const s = await host.begin(installation, "ui", "test");
        return s.bridge(action, input);
    };
    const inner = inProcessRuntime(workers, (a, i) => {
        calls.push({ action: a, input: i });
        return outside(a, i);
    });
    const runtime = {
        ...inner,
        invoke: (s, c, b) => inner.invoke(s, c, (a, i) => {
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
    const installation = {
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
    const pkg = new Map([
        ["manifest.json", enc.encode(JSON.stringify(manifest))],
    ]);
    if (manifest.worker)
        pkg.set(manifest.worker.entry, new Uint8Array());
    for (const [l, m] of Object.entries(opts.messages ?? {}))
        pkg.set(`locales/${l}.json`, enc.encode(JSON.stringify({ messages: m })));
    // Memory writes land before the first await, so the host is ready when this returns.
    void store.set(`inst:${slug}`, JSON.stringify(installation));
    void store.set(`pkg:${slug}`, Buffer.from(writeDepx(pkg)).toString("base64"));
    const kinds = manifest.settings ?? {};
    void store.set(`settings:${slug}`, JSON.stringify(Object.fromEntries(Object.entries(opts.settings ?? {}).map(([k, v]) => [
        k,
        v !== null && kinds[k]?.type === "secret" ? seal.seal(v) : v,
    ]))));
    const ext = store.ext(slug, opts.db ?? null);
    void ext.migrate(opts.db ?? { tables: {} }, null);
    const approvals = {};
    const use = (worker) => {
        workers[slug] = worker;
    };
    return {
        host,
        bridge: { call: (action, input) => outside(action, input) },
        tables: ext.tables,
        calls,
        fetches,
        // What the native "Allow <extension> to send to <url>?" dialog records on a yes.
        approve(purpose, url) {
            if (!manifest.permissions
                .map(parsePermission)
                .some((p) => p?.name === "net.fetch.approved" && p.arg === purpose))
                throw new DeploError("FORBIDDEN", `no net.fetch.approved: ${purpose} in the manifest`);
            const origin = new URL(url).origin;
            approvals[purpose] = [...new Set([...(approvals[purpose] ?? []), origin])];
            void store.set(`approved:${slug}`, JSON.stringify(approvals));
            return { id: `dst_${approvals[purpose].length}`, url };
        },
        async run(worker, name, input = {}, caller = {}) {
            use(worker);
            return (await host.call(slug, name, input, {
                user: caller.user ?? { id: "usr_test", name: "Test" },
                teamId: caller.teamId ?? null,
                locale: caller.locale ?? "en",
            }));
        },
        async schedule(worker, id, firedAt = new Date().toISOString()) {
            use(worker);
            if (!worker.onSchedule?.[id])
                throw new DeploError("NOT_FOUND", `no schedule "${id}"`);
            const s = await host.begin(installation, "cron", id);
            return host.runIn(s, {
                kind: "onSchedule",
                name: id,
                ctx: { scheduleId: id, firedAt, locale: instance.locale },
            });
        },
        async emit(worker, event, payload) {
            use(worker);
            return host.emit(event, payload);
        },
        async slot(worker, slot, place, caller = {}) {
            use(worker);
            return host.slot(slot, place, {
                user: caller.user ?? { id: "usr_test", name: "Test" },
                teamId: place.teamId,
                locale: caller.locale ?? "en",
            });
        },
        // What /api/ext/<slug><path> does: route, bearer, rate, body, handler, the long wait.
        async request(worker, method, url, init = {}) {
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
