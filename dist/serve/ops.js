import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "../host/host.js";
import { createInbound } from "../host/http.js";
import { postgresHostStore } from "../host/postgres.js";
import { quickjsRuntime } from "../host/runtime/quickjs.js";
import { sealer } from "../host/seal.js";
import { asset, frameDocument, initFor, landing, navigation } from "../host/shell.js";
import { DeploError } from "../v1/errors.js";
import { deploEngine, ENGINE_DDL } from "./engine/index.js";
import { deploGraphql, deploMcp } from "./graphql.js";
const need = (k) => process.env[k] ||
    (() => {
        throw new Error(`${k} is not set`);
    })();
export function configFromEnv() {
    const secret = need("EXT_SECRET");
    if (secret.length < 16)
        throw new Error("EXT_SECRET needs 16 characters or more");
    const list = (k) => (process.env[k] ?? "")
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
        denied: list("EXT_DENIED_CIDRS").map((c) => /^[0-9a-f.:]+\/\d{1,3}$/i.test(c)
            ? c
            : (() => {
                throw new Error(`EXT_DENIED_CIDRS: ${c} is not a CIDR`);
            })()),
    };
}
const b64 = (s) => new Uint8Array(Buffer.from(s, "base64"));
// The Extension Host beside a real Deplo: Postgres, the engine, the profile's packages.
export async function hostOps(c, sql) {
    for (const s of ENGINE_DDL.split(";").filter((x) => x.trim()))
        await sql.query(s);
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
                if (p)
                    return p;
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
        const profile = JSON.parse(readFileSync(c.profile, "utf8"));
        const dir = c.packages;
        const zips = readdirSync(dir)
            .filter((f) => f.endsWith(".depx"))
            .map((f) => new Uint8Array(readFileSync(join(dir, f))));
        await host.preinstall(profile, zips);
    }
    return opsFor(host, engine, c);
}
// Every host-side operation the front asks for, as plain JSON in and out: the IPC surface.
export function opsFor(host, engine, c) {
    const inbound = createInbound(host);
    return {
        can: (userId, permission, teamId) => host.core.can(userId, permission, teamId),
        async nav(area, userId, teamId) {
            const entries = await navigation(host, area, userId, teamId);
            const withEntry = await Promise.all(entries.map(async (e) => ({
                ...e,
                entry: (await host.registry.get(e.slug))?.manifest.ui?.entry ?? null,
            })));
            return { entries: withEntry, landing: await landing(host, userId) };
        },
        // The Shell's own App list, which the panel draws without any extension.
        apps: (teamId) => engine.core.run("apps.list", {}, {
            extension: { slug: "", installationId: "" },
            userId: null,
            capability: "view",
            teamId,
            runId: "",
        }),
        init: (slug, path, caller, theme) => initFor(host, slug, path, caller, { theme, brand: c.brand }),
        call: (slug, fn, input, caller) => host.call(slug, fn, input, caller),
        slot: (slot, place, caller) => host.slot(slot, place, caller),
        destination: (slug, purpose, url) => host.registry.approve(slug, purpose, url),
        frame: (slug) => frameDocument(host, slug, `${c.publicUrl}/ext/${slug}/`),
        async asset(slug, path) {
            const a = await asset(host, slug, path, c.publicUrl);
            return { body: Buffer.from(a.body).toString("base64"), headers: a.headers };
        },
        inbound: (slug, req) => inbound(slug, req),
        list: () => host.registry.list(),
        install: (zip) => host.install(b64(zip)),
        update: (zip) => host.update(b64(zip)),
        confirm: (slug) => host.confirm(slug),
        uninstall: (slug) => host.uninstall(slug),
        settings: (slug) => host.registry.describeSettings(slug),
        writeSettings: (slug, values) => host.registry.writeSettings(slug, values),
        setTeams: (slug, teams) => host.registry.setTeams(slug, teams),
        breaker: (slug) => host.breaker(slug),
        resetBreaker: (slug) => host.resetBreaker(slug),
        runs: (slug, limit = 50) => host.log.runs({ ...(slug ? { slug } : {}), limit }),
        decisions: (runId) => host.log.decisions(runId),
        emit: (event, payload) => host.emit(event, payload),
        outbox: () => engine.outbox(),
        activate: (token, password) => engine.activate(token, password),
        signInByLink: (token) => engine.signInByLink(token),
        sessionGet: (sid) => engine.sessions.get(sid),
        sessionPut: (sid, s) => engine.sessions.put(sid, s),
        sessionDel: (sid) => engine.sessions.del(sid),
        async tick() {
            const t = await host.tick();
            const events = [];
            for (const e of await engine.watch().catch(() => [])) {
                const r = await host.emit(e.event, e.payload).catch(() => null);
                events.push(`${e.event}${r ? `:${r.delivered.length}` : ":failed"}`);
            }
            return { ...t, deleted: await engine.sweep(), events };
        },
    };
}
export const NOT_AN_OP = (name) => new DeploError("NOT_FOUND", `no host operation ${name}`);
