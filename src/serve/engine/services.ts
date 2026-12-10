import { randomUUID } from "node:crypto";
import type { DeploError } from "../../v1/errors.js";
import type { AppLimits, JobState, ServerCapacity, ServiceTarget } from "../../v1/types.js";
import { lit } from "../graphql.js";
import type { Addresses } from "./addresses.js";
import {
  APP_FIELDS,
  type AppRec,
  type DeploApp,
  fits,
  type JobRec,
  keyOf,
  limitsOf,
  no,
  now,
  type ServiceRec,
} from "./records.js";
import type { EngineState } from "./state.js";

// What a service is over its life: provisioned, suspended, moved, terminated, and the jobs that track it.
export function services(s: EngineState, ip: Addresses) {
  const { gql, either, rec, servers, appBySlug, team, appRec, appsOfTarget, service, setService } =
    s;
  const { pool, assign, closeHistory } = ip;

  const stop = (a: AppRec) => gql(`mutation { stopApp(id: ${lit(a.appId)}) { id } }`, {}, a.teamId);
  const start = (a: AppRec) =>
    gql(`mutation { startApp(id: ${lit(a.appId)}) { id } }`, {}, a.teamId);

  async function destroy(t: ServiceTarget): Promise<void> {
    for (const a of await appsOfTarget(t)) {
      await gql(`mutation { deleteApp(id: ${lit(a.appId)}) }`, {}, a.teamId).catch(
        (e: DeploError) => {
          if (e.code !== "NOT_FOUND") throw e;
        },
      );
      await rec.del("app", a.appId);
    }
    if ("teamId" in t) await gql(`mutation { deleteTeam(teamId: ${lit(t.teamId)}) }`, {}, t.teamId);
    await closeHistory(t);
  }

  async function capacity(): Promise<ServerCapacity[]> {
    const apps = await rec.list<AppRec>("app");
    return (await servers()).map((s) => {
      const real = {
        cpuMillis: (s.cpuCores ?? 1) * 1000,
        memoryMb: s.memoryMb ?? 0,
        diskGb: s.diskGb ?? 0,
      };
      const sold = limitsOf(apps.filter((a) => a.serverId === s.id));
      const online = s.status === "online" || s.status === "connected" || s.status === "ok";
      return {
        id: s.id,
        name: s.name,
        online,
        offlineReason: online ? null : `The server is ${s.status}.`,
        real,
        sold,
        cpuOvercommit: real.cpuMillis
          ? Math.round((sold.cpuMillis / real.cpuMillis) * 100) / 100
          : 0,
      };
    });
  }

  async function job(
    kind: JobRec["kind"],
    teamId: string,
    slugs: string[],
    serverId: string | null,
  ): Promise<string> {
    const j: JobRec = {
      id: `job_${randomUUID()}`,
      status: "running",
      step: kind === "deploy" ? "build" : "move",
      error: null,
      updatedAt: now(),
      kind,
      teamId,
      slugs,
      serverId,
    };
    await rec.put("job", j.id, j);
    return j.id;
  }

  // A job settles when Deplo's own state says so: the deployment is ready, or every App sits on the new server.
  async function readJob(id: string): Promise<JobState> {
    const j = (await rec.get<JobRec>("job", id)) ?? no("NOT_FOUND", "no such job");
    if (j.status === "running") {
      let done = true;
      for (const slug of j.slugs) {
        const a = await appBySlug(j.teamId, slug);
        const d = a?.latestDeployment?.status;
        if (!a || d === "error" || d === "canceled") {
          Object.assign(j, {
            status: "failed",
            error: {
              code: "UNAVAILABLE",
              message: !a ? "the App is gone" : `the deployment ended ${d}`,
            },
          });
          break;
        }
        if (
          j.kind === "deploy"
            ? d !== "ready"
            : a.serverId !== j.serverId || a.status === "building" || a.status === "queued"
        )
          done = false;
      }
      if (j.status === "running" && done) Object.assign(j, { status: "succeeded", step: null });
      j.updatedAt = now();
      await rec.put("job", j.id, j);
    }
    const { kind: _k, teamId: _t, slugs: _s, serverId: _v, ...state } = j;
    return state;
  }

  const actions = {
    async "apps.provision_template"(i: {
      teamId: string;
      serverId: string;
      template: string;
      variant?: string;
      name: string;
      limits: AppLimits;
      newEnvironment: boolean;
      domain?: string;
    }) {
      const t = await team(i.teamId);
      const mine = (await rec.list<AppRec>("app")).filter((a) => a.teamId === i.teamId);
      if (t.quota.appsMax !== null && mine.length >= t.quota.appsMax)
        no("CONFLICT", `the team already has ${t.quota.appsMax} Apps`);
      const used = limitsOf(mine);
      const after = {
        cpuMillis: used.cpuMillis + i.limits.cpuMillis,
        memoryMb: used.memoryMb + i.limits.memoryMb,
        diskGb: used.diskGb + i.limits.diskGb,
      };
      if (!fits(t.quota, after)) no("CONFLICT", "the App does not fit in the team's quota");
      const made = await gql<{ createAppFromTemplate: DeploApp }>(
        `mutation($i: CreateAppFromTemplateInput!) { createAppFromTemplate(input: $i) { ${APP_FIELDS} } }`,
        {
          i: {
            templateSlug: i.template,
            ...(i.variant ? { variantSlug: i.variant } : {}),
            serverId: i.serverId,
            name: i.name,
            deploy: false,
          },
        },
        i.teamId,
      );
      const a = made.createAppFromTemplate;
      await gql(
        `mutation($l: ResourceLimitsInput!) { updateAppResources(id: ${lit(a.id)}, limits: $l) { id } }`,
        {
          l: {
            cpuMilli: i.limits.cpuMillis,
            memoryMb: i.limits.memoryMb,
            pidsLimit: Math.max(i.limits.processes, 16),
            storageGb: i.limits.diskGb,
          },
        },
        i.teamId,
      );
      await either(
        "redeploy",
        [
          [`mutation { redeploy(id: ${lit(a.id)}) { id } }`],
          [`mutation { redeploy(appId: ${lit(a.id)}) { id } }`],
        ],
        i.teamId,
      );
      await rec.put("app", a.id, {
        appId: a.id,
        teamId: i.teamId,
        slug: a.slug,
        serverId: i.serverId,
        limits: i.limits,
      } satisfies AppRec);
      return {
        appId: a.id,
        environmentId: null,
        jobId: await job("deploy", i.teamId, [a.slug], i.serverId),
        // Deplo names the App's domain after creating it.
        url: (await appBySlug(i.teamId, a.slug))?.productionUrl ?? a.productionUrl,
      };
    },
    async "apps.limits.write"(i: { appId: string; limits: AppLimits }) {
      const a = await appRec(i.appId);
      const t = await team(a.teamId);
      const others = limitsOf(
        (await rec.list<AppRec>("app")).filter((x) => x.teamId === a.teamId && x.appId !== a.appId),
      );
      const after = {
        cpuMillis: others.cpuMillis + i.limits.cpuMillis,
        memoryMb: others.memoryMb + i.limits.memoryMb,
        diskGb: others.diskGb + i.limits.diskGb,
      };
      if (!fits(t.quota, after)) no("CONFLICT", "the App would go over the team's quota");
      await gql(
        `mutation($l: ResourceLimitsInput!) { updateAppResources(id: ${lit(a.appId)}, limits: $l) { id } }`,
        {
          l: {
            cpuMilli: i.limits.cpuMillis,
            memoryMb: i.limits.memoryMb,
            pidsLimit: Math.max(i.limits.processes, 16),
            storageGb: i.limits.diskGb,
          },
        },
        a.teamId,
      );
      await rec.put("app", a.appId, { ...a, limits: i.limits });
      return { appId: a.appId };
    },
    "jobs.read": (i: { jobId: string }) => readJob(i.jobId),
    async "services.read"(t: ServiceTarget) {
      const s = await service(t);
      return { state: s.state, deleteAfter: s.deleteAfter };
    },
    async "services.suspend"(t: ServiceTarget) {
      for (const a of await appsOfTarget(t)) await stop(a);
      await setService({ ...(await service(t)), state: "suspended" });
      return { state: "suspended" };
    },
    async "services.unsuspend"(t: ServiceTarget) {
      for (const a of await appsOfTarget(t)) await start(a);
      await setService({ ...(await service(t)), state: "active", deleteAfter: null });
      return { state: "active" };
    },
    async "services.terminate"(i: ServiceTarget & { graceDays?: number }) {
      const t: ServiceTarget = "appId" in i ? { appId: i.appId } : { teamId: i.teamId };
      if (i.graceDays === 0) {
        await destroy(t);
        await setService({ key: keyOf(t), state: "deleted", deleteAfter: null });
        return { state: "deleted", deleteAfter: null };
      }
      for (const a of await appsOfTarget(t)) await stop(a);
      const deleteAfter = new Date(Date.now() + (i.graceDays ?? 7) * 86_400_000).toISOString();
      await setService({ key: keyOf(t), state: "terminating", deleteAfter });
      return { state: "terminating", deleteAfter };
    },
    async "services.cancel_termination"(t: ServiceTarget) {
      const s = await service(t);
      if (s.state !== "terminating") no("CONFLICT", "this service is not being terminated");
      for (const a of await appsOfTarget(t)) await start(a);
      await setService({ ...s, state: "active", deleteAfter: null });
      return { state: "active" };
    },
    async "services.move"(i: ServiceTarget & { serverId: string }) {
      const t: ServiceTarget = "appId" in i ? { appId: i.appId } : { teamId: i.teamId };
      const apps = await appsOfTarget(t);
      const target =
        (await capacity()).find((s) => s.id === i.serverId) ?? no("NOT_FOUND", "no such server");
      if (!target.online) no("CONFLICT", `${target.name} is offline`);
      const moving = limitsOf(apps.filter((a) => a.serverId !== i.serverId));
      if (target.sold.memoryMb + moving.memoryMb > target.real.memoryMb)
        no("CONFLICT", `${target.name} has no room for this service`);
      const addresses: { from: string; to: string }[] = [];
      const urls: { appId: string; url: string | null }[] = [];
      const all = await pool();
      const dedicated = apps.filter((a) =>
        all.some((x) => x.assignedTo?.appId === a.appId && x.pool === "dedicated"),
      ).length;
      const free = all.filter(
        (x) => x.serverId === i.serverId && x.pool === "dedicated" && !x.assignedTo,
      );
      if (free.length < dedicated)
        no(
          "CONFLICT",
          `${target.name} has ${free.length} free dedicated addresses, the service needs ${dedicated}`,
        );
      for (const a of apps) {
        const held = all.find((x) => x.assignedTo?.appId === a.appId && x.pool === "dedicated");
        const from =
          held?.address ??
          all.find((x) => x.serverId === a.serverId && x.pool === "shared")?.address;
        await gql(
          `mutation { moveAppToServer(id: ${lit(a.appId)}, serverId: ${lit(i.serverId)}) { id } }`,
          {},
          a.teamId,
        );
        await rec.put("app", a.appId, { ...a, serverId: i.serverId });
        urls.push({
          appId: a.appId,
          url: (await appBySlug(a.teamId, a.slug))?.productionUrl ?? null,
        });
        const to = await assign({ appId: a.appId }, held ? "dedicated" : "shared", i.serverId);
        if (from && from !== to) addresses.push({ from, to });
      }
      const teamId = "teamId" in t ? t.teamId : (apps[0] as AppRec).teamId;
      return {
        jobId: await job(
          "move",
          teamId,
          apps.map((a) => a.slug),
          i.serverId,
        ),
        addresses,
        urls,
      };
    },
    async "placement.pick"(r: {
      cpuMillis: number;
      memoryMb: number;
      diskGb: number;
      dedicatedIps?: number;
    }) {
      const all = await pool();
      const free = (id: string) =>
        all.filter((x) => x.serverId === id && x.pool === "dedicated" && !x.assignedTo).length;
      const room = (await capacity())
        .filter(
          (s) =>
            s.online &&
            s.real.memoryMb - s.sold.memoryMb >= r.memoryMb &&
            s.real.diskGb - s.sold.diskGb >= r.diskGb &&
            free(s.id) >= (r.dedicatedIps ?? 0),
        )
        .sort((a, b) => b.real.memoryMb - b.sold.memoryMb - (a.real.memoryMb - a.sold.memoryMb));
      return {
        serverId:
          room[0]?.id ??
          no(
            "CONFLICT",
            r.dedicatedIps
              ? `no server has room and ${r.dedicatedIps} free dedicated addresses`
              : "no server has room for this",
          ),
      };
    },
    "servers.capacity.read": () => capacity(),
    async "usage.read"(i: ServiceTarget & { period: string }) {
      const apps = await appsOfTarget("appId" in i ? { appId: i.appId } : { teamId: i.teamId });
      return {
        period: i.period,
        cpuSecondsUsed: 0,
        memoryPeakMb: limitsOf(apps).memoryMb,
        diskBytes: 0,
        backupBytes: 0,
        trafficOutBytes: 0,
      };
    },
  };

  return {
    actions,
    // Terminations whose grace ran out are deleted for real.
    async sweep(): Promise<string[]> {
      const gone: string[] = [];
      for (const s of await rec.list<ServiceRec>("service")) {
        if (s.state !== "terminating" || !s.deleteAfter || s.deleteAfter > now()) continue;
        const [kind, id] = s.key.split(":") as [string, string];
        await destroy(kind === "app" ? { appId: id } : { teamId: id });
        await setService({ ...s, state: "deleted", deleteAfter: null });
        gone.push(s.key);
      }
      return gone;
    },
  };
}
