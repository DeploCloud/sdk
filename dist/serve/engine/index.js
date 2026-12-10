import { randomUUID } from "node:crypto";
import { DEPLO_INSTANCE_PERMISSIONS } from "../../v1/catalog.js";
import { accounts } from "./accounts.js";
import { addresses } from "./addresses.js";
import { no, now, toApp } from "./records.js";
import { services } from "./services.js";
import { engineState } from "./state.js";
import { watch } from "./watch.js";
export { ENGINE_DDL } from "./records.js";
// The instance engine Deplo does not have yet, emulated in Postgres beside the real panel:
// quotas, service states, jobs, the IP pool, activation links and the email outbox.
// Every effect Deplo can already do (users, teams, Apps, stop, start, move, delete) is real.
// Team actions are not here: Deplo's own Esecutore runs them (EXT-13).
const INSTANCE = new Set(DEPLO_INSTANCE_PERMISSIONS);
export function deploEngine(o) {
    const s = engineState(o);
    const { gql, rec, users, appsOf } = s;
    const ip = addresses(s);
    const svc = services(s, ip);
    const acc = accounts(s);
    const seen = watch(s);
    const run = {
        ...acc.actions,
        ...svc.actions,
        ...ip.actions,
        "usage.read": (i) => seen.usage(i),
        // The panel's four setup steps as this Deplo really stands; a step it cannot do says why.
        async "setup.read"() {
            const d = await gql("{ backupDestinations { id } }").catch(() => ({ backupDestinations: null }));
            const step = (step, done, problem = null) => ({
                step,
                done,
                problem,
                path: `/settings/platform/${step}`,
            });
            return [
                step("branding", o.brand !== "Deplo"),
                step("appDomain", false, "this Deplo gives Apps generated addresses only"),
                step("email", false, "this Deplo cannot send email yet: messages wait in the outbox"),
                step("backups", !!d.backupDestinations?.length),
            ];
        },
        async "templates.list"() {
            const d = await gql("{ templateVariants { templateSlug variantSlug name variantName shortDescription } }");
            const by = new Map();
            for (const v of d.templateVariants) {
                const t = by.get(v.templateSlug) ?? {
                    slug: v.templateSlug,
                    name: v.name,
                    description: v.shortDescription ?? "",
                    logoUrl: null,
                    variants: [],
                    versions: ["latest"],
                };
                t.variants.push({ id: v.variantSlug, name: v.variantName });
                by.set(v.templateSlug, t);
            }
            return [...by.values()];
        },
    };
    const core = {
        // Team actions (apps.*, logs.read) are Deplo's own Esecutore now: serve emulates none of them.
        async run({ action, input }) {
            const f = run[action];
            return f
                ? f(input)
                : no("UNAVAILABLE", `${action} is not emulated by deplo-ext serve`);
        },
        async can(userId, permission, teamId) {
            const u = (await users()).find((x) => x.userId === userId);
            if (!u || u.suspended)
                return false;
            const own = await o.ownPermission(permission);
            if (own?.reach === "instance" || INSTANCE.has(permission))
                return u.isInstanceAdmin;
            if (!teamId)
                return false;
            const m = (await s.members(teamId).catch(() => [])).find((x) => x.userId === userId);
            if (!m)
                return false;
            if (own)
                return !!own.defaults[m.rank];
            return m.rank === "owner" || (m.capabilities ?? []).includes(permission);
        },
        instance: async () => ({ url: o.deploUrl, name: o.brand, locale: "en" }),
        frozen: async () => false,
        async alert(a) {
            const m = {
                id: `mail_${randomUUID()}`,
                at: now(),
                to: "admins",
                subject: a.title,
                text: a.body,
            };
            await rec.put("outbox", `${m.at}:${m.id}`, m);
        },
    };
    return {
        core,
        // The Shell's own App list, read as the operator: no extension and no badge involved.
        apps: async (teamId) => (await appsOf(teamId)).map(toApp),
        outbox: acc.outbox,
        activate: acc.activate,
        signInByLink: acc.signInByLink,
        sessions: acc.sessions,
        async sweep() {
            await acc.sessions.sweep();
            return svc.sweep();
        },
        watch: () => seen.tick(),
    };
}
