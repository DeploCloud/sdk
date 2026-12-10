import { describe, expect, test } from "bun:test";
import { deploEngine, ENGINE_DDL } from "../src/serve/engine/index.js";
import type { Gql } from "../src/serve/graphql.js";
import { DeploError } from "../src/v1/errors.js";
import { pglite } from "./pg.js";

// A pretend Deplo: just the fields the engine asks for, keyed on the operation's first field.
function fakeDeplo() {
  const calls: string[] = [];
  const apps = new Map<
    string,
    { id: string; slug: string; serverId: string; status: string; teamId: string }
  >();
  let n = 0;
  const gql: Gql = async <T>(query: string, v: Record<string, unknown> = {}, teamId?: string) => {
    const op = /\{\s*(\w+)/.exec(query.replace(/^[^{]*/, ""))?.[1] as string;
    calls.push(op);
    const arg = (n: string) => new RegExp(`${n}: "([^"]*)"`).exec(query)?.[1];
    const i = v.i as Record<string, unknown>;
    const out: Record<string, unknown> = {
      createTeam: { id: `team_${++n}` },
      mintRegistrationLink: `https://deplo.acme.com/register/tok${n}`,
      addExistingMember: { userId: "u" },
      removeMember: true,
      servers: [
        {
          id: "srv_a",
          name: "a",
          ip: "203.0.113.1",
          host: null,
          status: "online",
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
    };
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
  const publicGql: Gql = async <T>() =>
    ({ registerThroughLink: { viewer: { id: `usr_${++n}` } } }) as T;
  return { gql, publicGql, calls, apps };
}

const db = async () => {
  const sql = pglite();
  await sql.query(ENGINE_DDL);
  return sql;
};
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
    expect(moved.urls).toEqual([{ appId: app.appId, url: "https://blog.srv_b.deplo.site" }]);

    const gone = await run<{ state: string }>("services.terminate", {
      teamId: t.teamId,
      graceDays: 0,
    });
    expect(gone.state).toBe("deleted");
    expect(d.apps.size).toBe(0);
    expect(d.calls).toContain("deleteTeam");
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
});
