import type { EventName } from "../../v1/events.js";
import type { ServiceTarget, Usage } from "../../v1/types.js";
import { lit } from "../graphql.js";
import { type AppRec, type DeploApp, now } from "./records.js";
import type { EngineState } from "./state.js";

interface Sample {
  ts: number;
  cpu: number | null;
  memUsed: number | null;
  netTx: number | null;
}
interface Cursor {
  ts: number;
  netTx: number | null;
}
interface Total {
  cpuSeconds: number;
  memoryPeakMb: number;
  trafficOutBytes: number;
}
interface Seen {
  status: string;
  deployment: string | null;
  since: string;
}
export interface Fired {
  event: EventName;
  payload: Record<string, unknown>;
}

const MIB = 1024 * 1024;
// A gap longer than this is the panel not sampling, not the App running: it counts no CPU time.
const MAX_STEP_MS = 60_000;
const monthOf = (ts: number) => new Date(ts).toISOString().slice(0, 7);

// What Deplo does not hand an extension yet, read from Deplo once a minute: usage and events.
export function watch(s: EngineState) {
  const { gql, rec, appsOfTarget, appsOf, servers } = s;

  // Integrates the App's metrics history (one sample every few seconds) into monthly totals.
  async function sample(a: AppRec) {
    const h =
      (
        await gql<{ appMetricsHistory: Sample[] | null }>(
          `{ appMetricsHistory(appId: ${lit(a.appId)}) { ts cpu memUsed netTx } }`,
          {},
          a.teamId,
        )
      ).appMetricsHistory ?? [];
    let cur = await rec.get<Cursor>("usagecur", a.appId);
    const totals = new Map<string, Total>();
    for (const x of h) {
      if (cur && x.ts <= cur.ts) continue;
      const month = monthOf(x.ts);
      const t = totals.get(month) ??
        (await rec.get<Total>("usage", `${a.appId}:${month}`)) ?? {
          cpuSeconds: 0,
          memoryPeakMb: 0,
          trafficOutBytes: 0,
        };
      if (cur) {
        const step = Math.min(x.ts - cur.ts, MAX_STEP_MS) / 1000;
        t.cpuSeconds += ((x.cpu ?? 0) / 100) * step;
        if (x.netTx !== null && cur.netTx !== null)
          t.trafficOutBytes += x.netTx >= cur.netTx ? x.netTx - cur.netTx : x.netTx;
      }
      t.memoryPeakMb = Math.max(t.memoryPeakMb, Math.round((x.memUsed ?? 0) / MIB));
      totals.set(month, t);
      cur = { ts: x.ts, netTx: x.netTx ?? cur?.netTx ?? null };
    }
    for (const [month, t] of totals) await rec.put("usage", `${a.appId}:${month}`, t);
    if (cur) await rec.put("usagecur", a.appId, cur);
  }

  // Compares Deplo's Apps and servers with what it saw last time; the first look fires nothing.
  async function events(): Promise<Fired[]> {
    const fired: Fired[] = [];
    const looked = !!(await rec.get<boolean>("config", "watched"));
    const teams = (await gql<{ myTeams: { id: string }[] }>("{ myTeams { id } }")).myTeams;
    for (const { id: teamId } of teams)
      for (const a of await appsOf(teamId)) fired.push(...(await appEvents(teamId, a, looked)));
    for (const v of await servers()) {
      const was = await rec.get<Seen>("seen", `srv:${v.id}`);
      const down = v.status === "offline" || v.status === "error";
      if (!was || (was.status === "down") !== down) {
        await rec.put("seen", `srv:${v.id}`, {
          status: down ? "down" : "up",
          deployment: null,
          since: now(),
        } satisfies Seen);
        if (was && down)
          fired.push({
            event: "server.offline",
            payload: { serverId: v.id, serverName: v.name, since: now() },
          });
        if (was && !down)
          fired.push({ event: "server.online", payload: { serverId: v.id, serverName: v.name } });
      }
    }
    if (!looked) await rec.put("config", "watched", true);
    return fired;
  }

  async function appEvents(teamId: string, a: DeploApp, looked: boolean): Promise<Fired[]> {
    const stored = await rec.get<Seen>("seen", `app:${a.id}`);
    // After the first look an unseen App is new: no deploy of it was seen yet.
    const was = stored ?? (looked ? { status: a.status, deployment: null, since: now() } : null);
    const d = a.latestDeployment;
    const done = d && (d.status === "ready" || d.status === "error") ? `${d.id}:${d.status}` : null;
    const next: Seen = {
      status: a.status,
      deployment: done ?? was?.deployment ?? null,
      since: was && was.status === a.status ? was.since : now(),
    };
    if (!stored || was?.status !== next.status || was.deployment !== next.deployment)
      await rec.put("seen", `app:${a.id}`, next);
    if (!was) return [];
    const app = { teamId, appId: a.id, appName: a.name };
    const fired: Fired[] = [];
    if (was.status !== "error" && a.status === "error")
      fired.push({ event: "app.down", payload: { ...app, since: next.since } });
    if (was.status === "error" && a.status === "active")
      fired.push({
        event: "app.up",
        payload: { ...app, downForMs: Date.now() - Date.parse(was.since) },
      });
    if (d && done && done !== was.deployment)
      fired.push(
        d.status === "ready"
          ? { event: "deployment.succeeded", payload: { ...app, deploymentId: d.id } }
          : {
              event: "deployment.failed",
              payload: { ...app, deploymentId: d.id, reason: "the deploy did not finish" },
            },
      );
    return fired;
  }

  return {
    async tick(): Promise<Fired[]> {
      for (const a of await rec.list<AppRec>("app")) await sample(a).catch(() => {});
      return events();
    },
    // usage.read: the integrated CPU, memory and traffic, with disk and backups read live.
    async usage(i: ServiceTarget & { period: string }): Promise<Usage> {
      const apps = await appsOfTarget("appId" in i ? { appId: i.appId } : { teamId: i.teamId });
      const u: Usage = {
        period: i.period,
        cpuSecondsUsed: 0,
        memoryPeakMb: 0,
        diskBytes: 0,
        backupBytes: 0,
        trafficOutBytes: 0,
      };
      const disk = new Map<string, Map<string, number>>();
      for (const a of apps) {
        const t = await rec.get<Total>("usage", `${a.appId}:${i.period}`);
        u.cpuSecondsUsed += Math.round(t?.cpuSeconds ?? 0);
        // Each App's own peak, added up: never below what the team really reached.
        u.memoryPeakMb += t?.memoryPeakMb ?? 0;
        u.trafficOutBytes += t?.trafficOutBytes ?? 0;
        if (!disk.has(a.serverId)) {
          // Null until Deplo first measures the server.
          const w = await gql<{
            serverDiskUsage: { workloads: { id: string; bytes: number }[] } | null;
          }>(`{ serverDiskUsage(serverId: ${lit(a.serverId)}) { workloads { id bytes } } }`).catch(
            () => ({ serverDiskUsage: null }),
          );
          const list = w.serverDiskUsage?.workloads ?? [];
          disk.set(a.serverId, new Map(list.map((x) => [x.id, x.bytes])));
        }
        u.diskBytes += disk.get(a.serverId)?.get(a.appId) ?? 0;
        const b = await gql<{ backupRuns: { status: string; sizeBytes: number | null }[] }>(
          `{ backupRuns(appId: ${lit(a.appId)}) { status sizeBytes } }`,
          {},
          a.teamId,
        ).catch(() => ({ backupRuns: [] }));
        for (const r of b.backupRuns) if (r.status === "success") u.backupBytes += r.sizeBytes ?? 0;
      }
      return u;
    },
  };
}
