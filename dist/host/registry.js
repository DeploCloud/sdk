import { randomUUID } from "node:crypto";
import { diffDbSchema } from "../manifest/db.js";
import { checkPackage, sha256 } from "../package/check.js";
import { signedBy } from "../package/sign.js";
import { readDepx } from "../package/zip.js";
import { parsePermission } from "../v1/catalog.js";
import { DeploError } from "../v1/errors.js";
import { addedPermissions } from "./grants.js";
export const DEFAULT_QUOTA_MB = 25;
export const MAX_QUOTA_MB = 100;
const no = (message, code = "BAD_INPUT") => {
    throw new DeploError(code, message);
};
const b64 = (b) => Buffer.from(b).toString("base64");
export function cmpSemver(a, b) {
    const parse = (v) => {
        const [core, pre] = v.split("-", 2);
        return { n: core.split(".").map(Number), pre };
    };
    const x = parse(a);
    const y = parse(b);
    for (let i = 0; i < 3; i++)
        if (x.n[i] !== y.n[i])
            return (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (x.pre === y.pre)
        return 0;
    if (!x.pre)
        return 1;
    if (!y.pre)
        return -1;
    return x.pre < y.pre ? -1 : 1;
}
function compatible(m, deplo) {
    if (cmpSemver(deplo, m.compat.deploMin) < 0)
        no(`${m.name} needs Deplo ${m.compat.deploMin} or later`, "CONFLICT");
    if (m.compat.deploMax && cmpSemver(deplo, m.compat.deploMax) > 0)
        no(`${m.name} works up to Deplo ${m.compat.deploMax}`, "CONFLICT");
}
export function createRegistry(deps) {
    const { store } = deps;
    const read = async (k) => {
        const v = await store.get(k);
        return v === null ? null : JSON.parse(v);
    };
    const write = (k, v) => store.set(k, JSON.stringify(v));
    const cache = new Map();
    async function get(slug) {
        return read(`inst:${slug}`);
    }
    async function must(slug) {
        return (await get(slug)) ?? no(`${slug} is not installed`, "NOT_FOUND");
    }
    function checked(zip) {
        const r = checkPackage(zip);
        compatible(r.manifest, deps.deploVersion);
        return { ...r, signer: signedBy(r.files, deps.trustedKeys) };
    }
    async function put(i, zip) {
        await store.set(`pkg:${i.slug}`, b64(zip));
        cache.delete(i.slug);
        await write(`inst:${i.slug}`, i);
        return i;
    }
    async function migrate(i, next, prev, by) {
        await deps.beforeDdl?.(i, next, prev, by);
        await store.ext(i.slug, prev).migrate(next ?? { tables: {} }, prev);
    }
    async function add(zip, source, by) {
        const r = checked(zip);
        const { manifest: m } = r;
        if (await get(m.slug))
            no(`${m.slug} is already installed: update it instead`, "CONFLICT");
        if (m.profile && source !== "profile")
            no(`${m.name} comes only with the ${m.profile} profile`, "FORBIDDEN");
        if (source !== "upload" && !r.signer)
            no(`${m.name} is not signed by a key Deplo trusts`, "FORBIDDEN");
        // Recorded first, so the DDL's decision names an installation; a refused DDL takes it back.
        const i = await put({
            id: `exi_${randomUUID()}`,
            slug: m.slug,
            version: m.version,
            manifest: m,
            db: r.db,
            source,
            verified: r.signer !== null,
            state: "active",
            teams: "all",
            quotaMb: Math.min(m.storage?.quotaMb ?? DEFAULT_QUOTA_MB, MAX_QUOTA_MB),
            installedAt: new Date().toISOString(),
            pending: null,
        }, zip);
        try {
            await migrate(i, r.db, null, by);
        }
        catch (e) {
            for (const k of ["inst", "pkg"])
                await store.delete(`${k}:${m.slug}`);
            cache.delete(m.slug);
            throw e;
        }
        return i;
    }
    async function apply(i, zip, by) {
        const r = checked(zip);
        await migrate(i, r.db, i.db, by);
        await store.delete(`pkg-next:${i.slug}`);
        const keep = Object.keys(r.manifest.settings ?? {});
        const settings = (await read(`settings:${i.slug}`)) ?? {};
        await write(`settings:${i.slug}`, Object.fromEntries(Object.entries(settings).filter(([k]) => keep.includes(k))));
        return put({
            ...i,
            version: r.manifest.version,
            manifest: r.manifest,
            db: r.db,
            verified: r.signer !== null,
            state: "active",
            pending: null,
        }, zip);
    }
    // An update that asks for more waits for a person's yes; the running version keeps working.
    async function update(zip, source = "upload", by = null) {
        const r = checked(zip);
        const i = await must(r.manifest.slug);
        if (i.source === "profile" && source !== "profile")
            no(`${i.manifest.name} follows the Deplo release`, "FORBIDDEN");
        if (source !== "upload" && !r.signer)
            no(`${r.manifest.name} is not signed by a key Deplo trusts`, "FORBIDDEN");
        if (cmpSemver(r.manifest.version, i.version) <= 0)
            no(`${r.manifest.version} is not newer than ${i.version}`, "CONFLICT");
        const lost = i.db ? diffDbSchema(i.db, r.db ?? { tables: {} }) : [];
        if (lost.length)
            no(`the update would lose data: ${lost.join("; ")}`, "CONFLICT");
        const added = addedPermissions(i.manifest, r.manifest);
        if (!added.length || source === "profile")
            return apply(i, zip, by);
        await store.set(`pkg-next:${i.slug}`, b64(zip));
        const pending = { version: r.manifest.version, added };
        await write(`inst:${i.slug}`, { ...i, pending });
        return { ...i, pending };
    }
    return {
        get,
        async list() {
            const keys = await store.keys("inst:");
            return (await Promise.all(keys.map((k) => read(k)))).filter((i) => !!i);
        },
        async files(slug) {
            const hit = cache.get(slug);
            if (hit)
                return hit;
            const raw = (await store.get(`pkg:${slug}`)) ?? no(`${slug} is not installed`, "NOT_FOUND");
            const files = readDepx(Buffer.from(raw, "base64"));
            cache.set(slug, files);
            return files;
        },
        install: (zip, source = "upload", by = null) => add(zip, source, by),
        update,
        async confirm(slug, by = null) {
            const i = await must(slug);
            const zip = (await store.get(`pkg-next:${slug}`)) ?? no(`${slug} has no update waiting`, "NOT_FOUND");
            return apply(i, Buffer.from(zip, "base64"), by);
        },
        // Delete means delete: the code, its data, its settings. The decision log stays.
        async uninstall(slug) {
            const i = await must(slug);
            if (i.source === "profile")
                no(`${i.manifest.name} comes with the instance profile`, "FORBIDDEN");
            await store.ext(slug, i.db).drop();
            for (const k of ["inst", "pkg", "pkg-next", "settings", "approved", "private", "breaker"])
                await store.delete(`${k}:${slug}`);
            for (const k of await store.keys(`cron:${slug}:`))
                await store.delete(k);
            cache.delete(slug);
        },
        // Boot: the profile is written once; its pinned, signed extensions are installed or moved to the pin.
        async preinstall(profile, packages) {
            const was = await read("profile");
            if (was && was.name !== profile.name)
                no(`this instance is ${was.name}: the profile never changes`, "CONFLICT");
            await write("profile", profile);
            const out = [];
            for (const pin of profile.extensions) {
                const zip = packages.find((p) => sha256(p) === pin.sha256) ??
                    no(`${pin.slug} ${pin.version} is missing or not the pinned file`);
                const r = checked(zip);
                if (r.manifest.slug !== pin.slug || r.manifest.version !== pin.version)
                    no(`${pin.slug}: the package is not ${pin.version}`);
                if (!r.signer)
                    no(`${pin.slug} is not signed by DeploCloud`, "FORBIDDEN");
                if (r.manifest.profile !== profile.name)
                    no(`${pin.slug} is not for the ${profile.name} profile`);
                const i = await get(pin.slug);
                out.push(!i
                    ? await add(zip, "profile", null)
                    : i.version === pin.version
                        ? i
                        : await update(zip, "profile"));
            }
            return out;
        },
        profile: () => read("profile"),
        async setTeams(slug, teams) {
            return write(`inst:${slug}`, { ...(await must(slug)), teams });
        },
        async setQuota(slug, quotaMb) {
            if (!Number.isInteger(quotaMb) || quotaMb < 1 || quotaMb > MAX_QUOTA_MB)
                no(`the quota is 1 to ${MAX_QUOTA_MB} MB`);
            return write(`inst:${slug}`, { ...(await must(slug)), quotaMb });
        },
        async setState(slug, state) {
            return write(`inst:${slug}`, { ...(await must(slug)), state });
        },
        // Only people write settings; the worker reads them in clear through settings.read.
        async writeSettings(slug, values) {
            const i = await must(slug);
            const decl = i.manifest.settings ?? {};
            const now = (await read(`settings:${slug}`)) ?? {};
            for (const [k, v] of Object.entries(values)) {
                const d = decl[k] ?? no(`${i.manifest.name} has no setting "${k}"`);
                if (v !== null && d.type === "url") {
                    const u = URL.canParse(v) ? new URL(v) : null;
                    if (u?.protocol !== "https:")
                        no(`${d.label} must be an https address`);
                }
                now[k] = v === null ? null : d.type === "secret" ? deps.sealer.seal(v) : v;
            }
            await write(`settings:${slug}`, now);
        },
        async settings(slug) {
            const i = await must(slug);
            const now = (await read(`settings:${slug}`)) ?? {};
            return Object.fromEntries(Object.entries(i.manifest.settings ?? {}).map(([k, d]) => {
                const v = now[k] ?? null;
                return [k, v !== null && d.type === "secret" ? deps.sealer.open(v) : v];
            }));
        },
        // For the settings screen: a secret is only "set" or not, never shown.
        async describeSettings(slug) {
            const i = await must(slug);
            const now = (await read(`settings:${slug}`)) ?? {};
            return Object.entries(i.manifest.settings ?? {}).map(([key, d]) => ({
                key,
                ...d,
                value: d.type === "secret" ? null : (now[key] ?? null),
                set: now[key] != null,
            }));
        },
        // What the native "Allow <extension> to send to <url>?" dialog records on a yes.
        async approve(slug, purpose, url) {
            const i = await must(slug);
            if (!i.manifest.permissions
                .map(parsePermission)
                .some((p) => p?.name === "net.fetch.approved" && p.arg === purpose))
                no(`no net.fetch.approved: ${purpose} in the manifest`, "FORBIDDEN");
            const u = URL.canParse(url) ? new URL(url) : no(`${url} is not an address`);
            if (u.protocol !== "https:")
                no("only https addresses");
            const all = (await read(`approved:${slug}`)) ?? {};
            all[purpose] = [...new Set([...(all[purpose] ?? []), u.origin])];
            await write(`approved:${slug}`, all);
            return u.origin;
        },
        // An admin lets one private address through for this extension (allowPrivateEndpoint in Deplo).
        async allowPrivate(slug, host) {
            await must(slug);
            if (!/^[a-z0-9.-]+$/i.test(host))
                no(`${host} is not a host name`);
            const now = (await read(`private:${slug}`)) ?? [];
            await write(`private:${slug}`, [...new Set([...now, host.toLowerCase()])]);
        },
        privateDestinations: async (slug) => (await read(`private:${slug}`)) ?? [],
        approved: async (slug) => (await read(`approved:${slug}`)) ?? {},
    };
}
