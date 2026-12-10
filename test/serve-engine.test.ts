import { afterAll, describe, expect, test } from "bun:test";
import { deploEngine, ENGINE_DDL } from "../src/serve/engine/index.js";
import type { Gql } from "../src/serve/graphql.js";
import { DeploError } from "../src/v1/errors.js";
import { pglite } from "./pg.js";

// A pretend Deplo: just the fields the engine asks for, keyed on the operation's first field.
function fakeDeplo() {
  const calls: string[] = [];
  const apps = new Map<
    string,
    {
      id: string;
      slug: string;
      serverId: string;
      status: string;
      teamId: string;
      latestDeployment?: { id: string; status: string } | null;
    }
  >();
  // What Deplo measures and holds, for the watch and usage.read.
  const live = {
    history: [] as { ts: number; cpu: number; memUsed: number; netTx: number }[],
    disk: {} as Record<string, number> | null,
    backups: [] as { status: string; sizeBytes: number }[],
    destinations: [] as { id: string }[],
    serverStatus: "online",
    domains: new Map<string, { appId: string; name: string } & Record<string, unknown>>(),
    users: [] as { userId: string; name: string; isInstanceAdmin: boolean; suspended: boolean }[],
    members: new Map<string, Set<string>>(),
    refuseMembers: false,
  };
  const holding = () => [...live.members.keys()].find((t) => t.endsWith("accounts"));
  let n = 0;
  const gql: Gql = async <T>(query: string, v: Record<string, unknown> = {}, teamId?: string) => {
    const op = /\{\s*(\w+)/.exec(query.replace(/^[^{]*/, ""))?.[1] as string;
    calls.push(op);
    const arg = (n: string) => new RegExp(`${n}: "([^"]*)"`).exec(query)?.[1];
    const i = v.i as Record<string, unknown>;
    const out: Record<string, unknown> = {
      createTeam: { id: `team_${++n}${String(v.n).endsWith(" accounts") ? "accounts" : ""}` },
      mintRegistrationLink: `https://deplo.acme.com/register/tok${n}`,
      addExistingMember: { userId: "u" },
      members: [...(live.members.get(teamId as string) ?? [])].map((userId) => ({
        userId,
        rank: "member",
        capabilities: [],
      })),
      servers: [
        {
          id: "srv_a",
          name: "a",
          ip: "203.0.113.1",
          host: null,
          status: live.serverStatus,
          cpuCores: 4,
          memoryMb: 8192,
          diskGb: 100,
        },
        {
          id: "srv_b",
          name: "b",
          ip: "203.0.113.2",
          host: null,
          status: "online",
          cpuCores: 4,
          memoryMb: 8192,
          diskGb: 100,
        },
      ],
      updateAppResources: { id: v.id },
      redeploy: { id: v.id },
      stopApp: { id: v.id },
      startApp: { id: v.id },
      deleteApp: true,
      deleteTeam: true,
      appMetricsHistory: live.history,
      serverDiskUsage: live.disk && {
        workloads: Object.entries(live.disk).map(([id, bytes]) => ({ id, bytes })),
      },
      backupRuns: live.backups,
      backupDestinations: live.destinations,
      allUsers: live.users,
      myTeams: [...new Set([...apps.values()].map((a) => a.teamId))].map((id) => ({ id })),
      apps: [...apps.values()]
        .filter((a) => a.teamId === teamId)
        .map((a) => ({ ...a, name: a.slug, latestDeployment: a.latestDeployment ?? null })),
    };
    if (op === "createTeam") live.members.set((out[op] as { id: string }).id, new Set());
    if (op === "addExistingMember" && live.refuseMembers)
      throw new DeploError("FORBIDDEN", "no more members");
    if (op === "deleteTeam") live.members.delete(arg("teamId") as string);
    if (op === "addExistingMember")
      live.members.get((i.teamId ?? teamId) as string)?.add(i.userId as string);
    if (op === "removeMember") {
      const team = live.members.get((arg("teamId") ?? teamId) as string);
      if (!team?.delete(arg("userId") as string))
        throw new DeploError("NOT_FOUND", "Member not found");
      out[op] = true;
    }
    if (op === "domains")
      out[op] = [{ primary: true, service: "web", port: 8080, certProvider: "letsencrypt" }];
    if (op === "removeDomain") out[op] = live.domains.delete(arg("id") as string);
    if (op === "addDomain") {
      const id = `dom_${++n}`;
      // A stack routes a domain to one of its containers, as its generated address does.
      if (!v.c) throw new DeploError("BAD_INPUT", "Select the container this domain routes to.");
      live.domains.set(id, { appId: arg("appId") as string, name: v.n as string, ...v.c });
      out[op] = { id };
    }
    if (op === "appLogsSnapshot")
      throw Object.assign(new DeploError("BAD_INPUT", "no such field"), { schema: true });
    if (op === "createAppFromTemplate") {
      const a = {
        id: `prj_${++n}`,
        slug: `${i.name}`,
        serverId: i.serverId as string,
        status: "idle",
        teamId: teamId as string,
      };
      apps.set(a.id, a);
      out[op] = {
        ...a,
        name: i.name,
        productionUrl: null,
        projectId: null,
        updatedAt: null,
        latestDeployment: null,
      };
    }
    if (op === "app") {
      const a = [...apps.values()].find((x) => x.slug === v.s);
      // A generated domain names the server the App runs on.
      const productionUrl = a && `https://${a.slug}.${a.serverId}.deplo.site`;
      out[op] = a ? { ...a, productionUrl, latestDeployment: { status: "ready" } } : null;
    }
    if (op === "moveAppToServer") {
      const a = apps.get(arg("id") as string);
      if (a) a.serverId = arg("serverId") as string;
      out[op] = { id: v.id };
    }
    if (op === "deleteApp") apps.delete(arg("id") as string);
    if (!(op in out)) throw new DeploError("BAD_INPUT", `fake Deplo has no ${op}`);
    return { [op]: out[op] } as T;
  };
  const publicGql: Gql = async <T>() => {
    const userId = `usr_${++n}`;
    live.users.push({ userId, name: "Ann", isInstanceAdmin: false, suspended: false });
    live.members.get(holding() as string)?.add(userId);
    return { registerThroughLink: { viewer: { id: userId } } } as T;
  };
  return { gql, publicGql, calls, apps, live };
}

// One Postgres for the file, emptied per test: a PGlite each would weigh on the QuickJS tests.
let shared: ReturnType<typeof pglite> | null = null;
const db = async () => {
  if (!shared) {
    shared = pglite();
    await shared.query(ENGINE_DDL);
  }
  await shared.query("delete from engine_records");
  return shared;
};
afterAll(() => shared?.pg.close());
const badge = {
  extension: { slug: "hosting", installationId: "i" },
  userId: null,
  capability: "",
  teamId: null,
  runId: "r",
};
const quota = {
  cpuMillis: 2000,
  memoryMb: 2048,
  diskGb: 20,
  processes: 256,
  backupGb: 5,
  bandwidthMbit: null,
  appsMax: 2,
  databasesMax: null,
};
const limits = { cpuMillis: 500, memoryMb: 512, diskGb: 5, processes: 128 };

describe("serve engine", () => {
  test("a customer from sign-up to deletion, against Deplo's own calls", async () => {
    const d = fakeDeplo();
    const e = deploEngine({
      ...d,
      sql: await db(),
      deploUrl: "https://deplo.acme.com",
      publicUrl: "https://ext.acme.com",
      brand: "Acme",
      extraAddresses: { a: ["203.0.113.50"], b: ["203.0.113.60"] },
      ownPermission: async () => null,
    });
    const run = <T>(a: string, i: unknown) => e.core.run(a, i, badge) as Promise<T>;

    const u = await run<{ userId: string; created: boolean }>("users.provision", {
      email: "Ann@Acme.com",
      name: "Ann",
    });
    expect(u.created).toBe(true);
    expect(
      (await run<{ created: boolean }>("users.provision", { email: "ann@acme.com", name: "Ann" }))
        .created,
    ).toBe(false);
    const link = await run<{ url: string }>("users.activation_link", { userId: u.userId });
    expect(link.url).toStartWith("https://ext.acme.com/activate/");

    const t = await run<{ teamId: string }>("teams.provision", {
      name: "Ann's",
      ownerUserId: u.userId,
      quota,
      ceiling: ["deploy_apps"],
    });
    const app = await run<{ appId: string; jobId: string }>("apps.provision_template", {
      teamId: t.teamId,
      serverId: "srv_a",
      template: "wordpress",
      name: "blog",
      limits,
      newEnvironment: false,
    });
    expect(d.calls).toContain("updateAppResources");
    expect((await run<{ status: string }>("jobs.read", { jobId: app.jobId })).status).toBe(
      "succeeded",
    );

    // Over the quota is refused before Deplo is asked.
    await expect(
      run("apps.limits.write", { appId: app.appId, limits: { ...limits, memoryMb: 4096 } }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const ip = await run<{ address: string }>("ip.assign", {
      target: { appId: app.appId },
      kind: "dedicated",
      serverId: "srv_a",
    }).catch((x) => x);
    expect(ip).toMatchObject({ code: "CONFLICT" });
    await run("ip.pool.write", { address: "203.0.113.50", pool: "dedicated" });
    expect(
      (
        await run<{ address: string }>("ip.assign", {
          target: { appId: app.appId },
          kind: "dedicated",
          serverId: "srv_a",
        })
      ).address,
    ).toBe("203.0.113.50");
    const hits = await run<{ matches: unknown[] }>("abuse.lookup", {
      address: "203.0.113.50",
      at: new Date().toISOString(),
    });
    expect(hits.matches).toHaveLength(1);

    expect((await run<{ state: string }>("services.suspend", { teamId: t.teamId })).state).toBe(
      "suspended",
    );
    expect(d.calls).toContain("stopApp");
    // A dedicated address must be waiting on the new server before anything moves.
    await expect(
      run("services.move", { teamId: t.teamId, serverId: "srv_b" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(d.calls).not.toContain("moveAppToServer");
    // Placement looks for free dedicated addresses too, not only room.
    const small = { cpuMillis: 100, memoryMb: 64, diskGb: 1 };
    await expect(run("placement.pick", { ...small, dedicatedIps: 1 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await run("ip.pool.write", { address: "203.0.113.60", pool: "dedicated" });
    expect(await run("placement.pick", { ...small, dedicatedIps: 1 })).toEqual({
      serverId: "srv_b",
    });
    const moved = await run<{
      addresses: { from: string; to: string }[];
      urls: { appId: string; url: string | null }[];
    }>("services.move", {
      teamId: t.teamId,
      serverId: "srv_b",
    });
    expect(moved.addresses).toEqual([{ from: "203.0.113.50", to: "203.0.113.60" }]);
    // The dedicated address carries a name of its own, moved with it.
    expect(moved.urls).toEqual([{ appId: app.appId, url: "https://blog.203-0-113-60.deplo.site" }]);
    expect([...d.live.domains.values()]).toEqual([
      {
        appId: app.appId,
        name: "blog.203-0-113-60.deplo.site",
        service: "web",
        port: 8080,
        certProvider: "letsencrypt",
      },
    ]);

    const gone = await run<{ state: string }>("services.terminate", {
      teamId: t.teamId,
      graceDays: 0,
    });
    expect(gone.state).toBe("deleted");
    expect(d.apps.size).toBe(0);
    // Its team is gone from the records too, so no session lists it.
    await expect(run("teams.rename", { teamId: t.teamId, name: "x" })).rejects.toThrow(
      "did not make this team",
    );
    expect(d.calls).toContain("deleteTeam");
  });

  test("a free address follows the server it is configured on", async () => {
    const d = fakeDeplo();
    const sql = await db();
    const on = (server: string) =>
      deploEngine({
        ...d,
        sql,
        deploUrl: "https://d",
        publicUrl: "https://x",
        brand: "Acme",
        extraAddresses: { [server]: ["203.0.113.70"] },
        ownPermission: async () => null,
      });
    const where = async (server: string) =>
      (
        (await on(server).core.run("ip.pool.read", {}, badge)) as {
          address: string;
          serverId: string;
        }[]
      ).find((a) => a.address === "203.0.113.70")?.serverId;
    expect(await where("a")).toBe("srv_a");
    expect(await where("b")).toBe("srv_b");
  });

  test("a grace period ends in the sweep", async () => {
    const d = fakeDeplo();
    const e = deploEngine({
      ...d,
      sql: await db(),
      deploUrl: "https://d",
      publicUrl: "https://x",
      brand: "Acme",
      ownPermission: async () => null,
    });
    const run = <T>(a: string, i: unknown) => e.core.run(a, i, badge) as Promise<T>;
    const u = await run<{ userId: string }>("users.provision", {
      email: "bo@acme.com",
      name: "Bo",
    });
    const t = await run<{ teamId: string }>("teams.provision", {
      name: "Bo",
      ownerUserId: u.userId,
      quota,
      ceiling: [],
    });
    const r = await run<{ state: string; deleteAfter: string }>("services.terminate", {
      teamId: t.teamId,
      graceDays: 1,
    });
    expect(r.state).toBe("terminating");
    expect(await e.sweep()).toEqual([]);
    await run("services.cancel_termination", { teamId: t.teamId });
    expect((await run<{ state: string }>("services.read", { teamId: t.teamId })).state).toBe(
      "active",
    );
  });

  // A Deplo with one customer App on srv_a, for the tests of what serve reads from Deplo.
  async function withApp(mcp?: Parameters<typeof deploEngine>[0]["mcp"]) {
    const d = fakeDeplo();
    const e = deploEngine({
      ...d,
      ...(mcp && { mcp }),
      sql: await db(),
      deploUrl: "https://d",
      publicUrl: "https://ext.acme.com",
      brand: "Acme Cloud",
      ownPermission: async () => null,
    });
    const run = <T>(a: string, i: unknown, teamId: string | null = null) =>
      e.core.run(a, i, { ...badge, teamId }) as Promise<T>;
    const u = await run<{ userId: string }>("users.provision", {
      email: "bo@acme.com",
      name: "Bo",
    });
    const t = await run<{ teamId: string }>("teams.provision", {
      name: "Bo",
      ownerUserId: u.userId,
      quota,
      ceiling: [],
    });
    const app = await run<{ appId: string }>("apps.provision_template", {
      teamId: t.teamId,
      serverId: "srv_a",
      template: "wordpress",
      name: "blog",
      limits,
      newEnvironment: false,
    });
    return { d, e, run, userId: u.userId, teamId: t.teamId, appId: app.appId };
  }

  test("a customer's second team leaves the holding team alone", async () => {
    const { d, run, userId } = await withApp();
    const t = await run<{ teamId: string }>("teams.provision", {
      name: "Bo again",
      ownerUserId: userId,
      quota,
      ceiling: [],
    });
    expect(t.teamId).toStartWith("team_");
    expect(d.calls.filter((c) => c === "removeMember")).toHaveLength(1);
  });

  test("a team that cannot take its owner is not left behind", async () => {
    const { d, run, userId } = await withApp();
    const before = [...d.live.members.keys()];
    d.live.refuseMembers = true;
    await expect(
      run("teams.provision", { name: "Bo 3", ownerUserId: userId, quota, ceiling: [] }),
    ).rejects.toThrow("no more members");
    expect([...d.live.members.keys()]).toEqual(before);
  });

  test("usage adds up Deplo's metrics, disk and backups", async () => {
    const { d, e, run, appId } = await withApp();
    const at = Date.parse("2026-12-10T10:00:00Z");
    d.live.history = [0, 5, 10].map((s, k) => ({
      ts: at + s * 1000,
      cpu: 50,
      memUsed: (100 + k * 50) * 1024 * 1024,
      netTx: 1000 + k * 1000,
    }));
    d.live.disk = { [appId]: 4096 };
    d.live.backups = [
      { status: "success", sizeBytes: 500 },
      { status: "failed", sizeBytes: 900 },
    ];
    await e.watch();
    // The same samples again count once.
    await e.watch();
    const u = await run("usage.read", { appId, period: "2026-12" });
    expect(u).toEqual({
      period: "2026-12",
      cpuSecondsUsed: 5,
      memoryPeakMb: 200,
      diskBytes: 4096,
      backupBytes: 500,
      trafficOutBytes: 2000,
    });
    // A server Deplo has not measured yet holds no disk, rather than failing the read.
    d.live.disk = null;
    expect(await run("usage.read", { appId, period: "2026-12" })).toMatchObject({ diskBytes: 0 });
  });

  test("events come from what changed in Deplo since the last look", async () => {
    const { d, e, appId, teamId } = await withApp();
    const app = d.apps.get(appId) as { status: string; latestDeployment?: unknown };
    app.status = "active";
    expect(await e.watch()).toEqual([]);
    app.status = "error";
    d.live.serverStatus = "offline";
    const down = await e.watch();
    expect(down.map((f) => f.event).sort()).toEqual(["app.down", "server.offline"]);
    expect(down.find((f) => f.event === "app.down")?.payload).toMatchObject({
      teamId,
      appId,
      appName: "blog",
    });
    app.status = "active";
    app.latestDeployment = { id: "dpl_1", status: "ready" };
    expect((await e.watch()).map((f) => f.event).sort()).toEqual([
      "app.up",
      "deployment.succeeded",
    ]);
    expect(await e.watch()).toEqual([]);
    // An App born after the first look is new, not already known: its first deploy counts.
    d.apps.set("prj_new", {
      id: "prj_new",
      slug: "fresh",
      serverId: "srv_a",
      status: "error",
      teamId,
      latestDeployment: { id: "dpl_2", status: "error" },
    });
    expect((await e.watch()).map((f) => f.event)).toEqual(["deployment.failed"]);
  });

  test("logs go through Deplo's MCP when its GraphQL has none", async () => {
    const asked: unknown[] = [];
    const { run, appId, teamId } = await withApp(async <T>(tool: string, args: unknown) => {
      asked.push([tool, args]);
      return { container: "blog-1", text: "a\nb\n", truncated: false } as T;
    });
    expect(await run("logs.read", { appId, lines: 2 }, teamId)).toEqual({
      container: "blog-1",
      lines: ["a", "b"],
      truncated: false,
    });
    expect(asked).toEqual([["logs", { kind: "app", id: appId, lines: 2 }]]);
  });

  test("setup steps say how this Deplo really stands", async () => {
    const { d, run } = await withApp();
    const done = async () =>
      Object.fromEntries(
        (await run<{ step: string; done: boolean }[]>("setup.read", {})).map((x) => [
          x.step,
          x.done,
        ]),
      );
    expect(await done()).toEqual({
      branding: true,
      appDomain: false,
      email: false,
      backups: false,
    });
    d.live.destinations = [{ id: "dst_1" }];
    expect((await done()).backups).toBe(true);
  });

  test("a sign-in link is for the customer's own team, and works once", async () => {
    const { e, run, userId, teamId } = await withApp();
    await expect(run("users.sso_link", { userId, teamId: "team_other" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const l = await run<{ url: string }>("users.sso_link", { userId, teamId });
    const token = l.url.split("/sso/")[1] as string;
    expect(l.url).toStartWith("https://ext.acme.com/sso/");
    expect(await e.signInByLink(token)).toMatchObject({
      id: userId,
      admin: false,
      teams: [{ id: teamId }],
    });
    await expect(e.signInByLink(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
