import { randomUUID } from "node:crypto";
import type { Core } from "../../host/types.js";
import { DEPLO_INSTANCE_PERMISSIONS } from "../../v1/catalog.js";
import { DeploError } from "../../v1/errors.js";
import type { SetupStep, Template } from "../../v1/types.js";
import { lit } from "../graphql.js";
import { accounts } from "./accounts.js";
import { addresses } from "./addresses.js";
import { no, now, type OutboxRec, toApp, toAppWithDeploy } from "./records.js";
import { services } from "./services.js";
import { type EngineOptions, engineState } from "./state.js";
import { watch } from "./watch.js";

export { ENGINE_DDL, type OutboxRec } from "./records.js";
export type { EngineOptions } from "./state.js";

// The instance engine Deplo does not have yet, emulated in Postgres beside the real panel:
// quotas, service states, jobs, the IP pool, activation links and the email outbox.
// Every effect Deplo can already do (users, teams, Apps, stop, start, move, delete) is real.

const INSTANCE = new Set<string>(DEPLO_INSTANCE_PERMISSIONS);

export function deploEngine(o: EngineOptions) {
  const s = engineState(o);
  const { gql, either, rec, users, appsOf } = s;
  const ip = addresses(s);
  const svc = services(s, ip);
  const acc = accounts(s);
  const seen = watch(s);

  const run: Record<string, (i: never) => unknown> = {
    ...acc.actions,
    ...svc.actions,
    ...ip.actions,
    "usage.read": (i: Parameters<typeof seen.usage>[0]) => seen.usage(i),
    // The panel's four setup steps as this Deplo really stands; a step it cannot do says why.
    async "setup.read"(): Promise<SetupStep[]> {
      const d = await gql<{ backupDestinations: { id: string }[] | null }>(
        "{ backupDestinations { id } }",
      ).catch(() => ({ backupDestinations: null }));
      const step = (step: SetupStep["step"], done: boolean, problem: string | null = null) => ({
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
    async "templates.list"(): Promise<Template[]> {
      const d = await gql<{
        templateVariants: {
          templateSlug: string;
          variantSlug: string;
          name: string;
          variantName: string;
          shortDescription: string | null;
        }[];
      }>("{ templateVariants { templateSlug variantSlug name variantName shortDescription } }");
      const by = new Map<string, Template>();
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

  // Team actions any extension can hold (Uptime's), against the badge's team.
  const teamRun: Record<string, (i: never, teamId: string) => unknown> = {
    async "apps.list"(_: unknown, teamId: string) {
      return (await appsOf(teamId)).map(toApp);
    },
    async "apps.read"(i: { appId: string }, teamId: string) {
      const a =
        (await appsOf(teamId)).find((x) => x.id === i.appId) ?? no("NOT_FOUND", "no such App");
      return toAppWithDeploy(a);
    },
    async "apps.restart"(i: { appId: string }, teamId: string) {
      await gql(`mutation { stopApp(id: ${lit(i.appId)}) { id } }`, {}, teamId);
      await gql(`mutation { startApp(id: ${lit(i.appId)}) { id } }`, {}, teamId);
      return { accepted: true };
    },
    async "logs.read"(i: { appId: string; lines?: number; container?: string }, teamId: string) {
      type Snapshot = { container: string; text: string; truncated: boolean } | null;
      const d = await gql<{ appLogsSnapshot: Snapshot }>(
        `query($l: Int, $c: String) { appLogsSnapshot(appId: ${lit(i.appId)}, lines: $l, container: $c) { container text truncated } }`,
        { l: i.lines ?? 100, c: i.container ?? null },
        teamId,
      ).catch(async (e: { schema?: boolean }) => {
        if (!e.schema) throw e;
        if (!o.mcp) throw new DeploError("UNAVAILABLE", "this Deplo cannot read logs over its API");
        const args = { kind: "app", id: i.appId, lines: i.lines ?? 100, container: i.container };
        return { appLogsSnapshot: await o.mcp<Snapshot>("logs", args, teamId) };
      });
      const s = d.appLogsSnapshot;
      return {
        container: s?.container ?? "",
        lines: (s?.text ?? "").split("\n").filter(Boolean),
        truncated: !!s?.truncated,
      };
    },
  };

  const core: Core = {
    async run(action, input, badge) {
      const f = run[action];
      if (f) return f(input as never);
      const g = teamRun[action];
      if (g) return g(input as never, badge.teamId ?? no("BAD_INPUT", `${action} needs a team`));
      return no("UNAVAILABLE", `${action} is not emulated by deplo-ext serve`);
    },
    async can(userId, permission, teamId) {
      const u = (await users()).find((x) => x.userId === userId);
      if (!u || u.suspended) return false;
      const own = await o.ownPermission(permission);
      if (own?.reach === "instance" || INSTANCE.has(permission)) return u.isInstanceAdmin;
      if (!teamId) return false;
      const m = (
        await either<{
          members: { userId: string; rank: string; capabilities: string[] | null }[];
        }>(
          "members",
          [
            ["{ members(limit: 500) { userId rank capabilities } }"],
            ["{ members { userId rank: role capabilities } }"],
          ],
          teamId,
        ).catch(() => ({ members: [] }))
      ).members.find((x) => x.userId === userId);
      if (!m) return false;
      if (own) return !!own.defaults[m.rank];
      return m.rank === "owner" || (m.capabilities ?? []).includes(permission);
    },
    instance: async () => ({ url: o.deploUrl, name: o.brand, locale: "en" }),
    frozen: async () => false,
    async alert(a) {
      const m: OutboxRec = {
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
