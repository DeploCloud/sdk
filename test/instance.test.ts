import { describe, expect, test } from "bun:test";
import {
  EXTENSION_ACTIONS,
  type HostingSettings,
  INSTANCE_ACTIONS,
  type InstanceAction,
  type InstanceApp,
  type InstanceInput,
  type InstanceOutputs,
  type InstanceTeam,
  type InstanceTemplate,
  instanceInputs,
  PROFILES,
  parseManifest,
  type ServerCapacity,
  type TeamUsage,
} from "../src/manifest/index.js";
import { exampleManifest } from "./fixtures.js";

const manifestWith = (change: Record<string, unknown>, ...permissions: string[]) => {
  const m = exampleManifest();
  return parseManifest({ ...m, permissions: [...m.permissions, ...permissions], ...change });
};
const errors = (r: ReturnType<typeof parseManifest>) => (r.ok ? "" : r.errors.join("\n"));

describe("profile", () => {
  test("an instance action without a profile does not validate", () => {
    for (const a of INSTANCE_ACTIONS)
      expect(errors(manifestWith({}, a))).toContain(
        `"${a}" is only for an extension of the hosting profile`,
      );
  });

  test("an instance action with profile hosting validates", () => {
    const r = manifestWith({ profile: "hosting" }, ...INSTANCE_ACTIONS);
    expect(errors(r)).toBe("");
    if (r.ok) expect(r.manifest.profile).toBe("hosting");
    expect(errors(manifestWith({ profile: "hosting" }, "teams.suspend: x"))).toMatch(
      /takes no parameter/,
    );
  });

  test("an unknown profile does not validate", () => {
    expect(PROFILES).toEqual(["hosting"]);
    for (const profile of ["standard", "", null])
      expect(errors(manifestWith({ profile }))).toMatch(/profile/);
  });

  test("quotaMb: 1024 with a profile, 101 refused without", () => {
    const quota = (quotaMb: number, profile?: string) =>
      errors(manifestWith({ storage: { quotaMb }, ...(profile && { profile }) }));
    expect(quota(100)).toBe("");
    expect(quota(101)).toMatch(/storage.quotaMb: Too big/);
    expect(quota(1024, "hosting")).toBe("");
    expect(quota(1025, "hosting")).toMatch(/storage.quotaMb: Too big/);
  });
});

describe("instance actions", () => {
  const ok = (action: InstanceAction, input: unknown) =>
    instanceInputs[action].safeParse(input).success;

  test("every instance action has an input schema", () => {
    expect(INSTANCE_ACTIONS).toHaveLength(38);
    expect(Object.keys(instanceInputs).sort()).toEqual([...INSTANCE_ACTIONS].sort());
    const typed: (o: InstanceOutputs) => Record<InstanceAction, unknown> = (o) => o;
    expect(typed).toBeFunction();
  });

  test("no instance action is also in EXTENSION_ACTIONS", () => {
    const today = EXTENSION_ACTIONS as readonly string[];
    expect(INSTANCE_ACTIONS.filter((a) => today.includes(a))).toEqual([]);
    expect(today).toHaveLength(55);
  });

  // One good input for each action: an unknown field on it is always refused.
  const good: { [A in InstanceAction]: InstanceInput<A> } = {
    "users.provision": { email: "ann@example.com", name: "Ann", locale: "pt-BR" },
    "users.read": { email: "ann@example.com" },
    "users.update": { userId: "u", locale: "it" },
    "users.activation_link": { userId: "u", send: true },
    "users.login_link": { userId: "u", teamId: "t" },
    "users.export": { userId: "u", cursor: "c" },
    "teams.provision": {
      name: "A",
      ownerUserId: "u",
      preset: "one_app",
      deleteWhenEmpty: true,
      serverId: "srv_1",
    },
    "teams.rename": { teamId: "t", name: "B" },
    "teams.suspend": { teamId: "t", reason: "unpaid", payUrl: "https://pay.example/1" },
    "teams.reactivate": { teamId: "t" },
    "teams.close": { teamId: "t", graceDays: 0 },
    "teams.cancel_close": { teamId: "t" },
    "teams.ceiling": { teamId: "t", preset: null },
    "teams.quota": { teamId: "t", quota: { cpuMillis: 2000, maxApps: 0, upgradeUrl: null } },
    "teams.smtp": { teamId: "t", open: true },
    "apps.provision_template": {
      teamId: "t",
      templateSlug: "n8n",
      serverId: "s",
      inputs: { API_KEY: "k" },
    },
    "apps.suspend": { appId: "a", payUrl: null },
    "apps.reactivate": { appId: "a" },
    "apps.close": { appId: "a", reason: "ended" },
    "apps.cancel_close": { appId: "a" },
    "apps.move_server": { appId: "a", serverId: "s" },
    "ip.pool.read": { serverId: "s" },
    "ip.pool.set": { serverId: "s", address: "2001:db8::1", kind: null },
    "ip.subnets.read": { serverId: "s" },
    "ip.subnets.set": { serverId: "s", cidr: "192.0.2.0/29", use: "team", teamId: "t" },
    "ip.subnets.remove": { serverId: "s", cidr: "2001:db8::/64" },
    "ip.assign": { serverId: "s", address: "192.0.2.1", teamId: "t", billingClientRef: "42" },
    "ip.release": { assignmentId: "i" },
    "ip.history": { address: "192.0.2.1" },
    "instance.teams.read": {},
    "servers.capacity": {},
    "usage.read": { teamId: "t", month: "previous" },
    "templates.read": {},
    "abuse.search": { ip: "192.0.2.1", at: "2026-12-25T10:00:00+01:00", windowMinutes: 10 },
    "email.send": { to: "ann@example.com", subject: "Hi", text: "Hello\nAnn" },
    "destinations.approve": { op: "approve", origin: "https://billing.example:8443" },
    "hosting.settings.write": { op: "write", graceDays: 14 },
    "servers.accept": { serverId: "s", accepted: false },
  };

  test("takes a good input of each action, and no unknown field", () => {
    for (const a of INSTANCE_ACTIONS) {
      expect(instanceInputs[a].safeParse(good[a]).error?.message ?? a).toBe(a);
      expect(ok(a, { ...good[a], extra: 1 }) ? a : "refused").toBe("refused");
    }
  });

  test("users.login_link takes a team or an App, not both", () => {
    expect(ok("users.login_link", { userId: "u", appId: "a" })).toBe(true);
    expect(ok("users.login_link", { userId: "u" })).toBe(false);
    expect(ok("users.login_link", { userId: "u", teamId: "t", appId: "a" })).toBe(false);
  });

  test("a suspension's payUrl is left out, an https link or null, and stays as given", () => {
    for (const [a, id] of [
      ["teams.suspend", { teamId: "t" }],
      ["apps.suspend", { appId: "a" }],
    ] as const) {
      for (const v of [id, { ...id, payUrl: "https://pay.example/2" }, { ...id, payUrl: null }])
        expect<unknown>(instanceInputs[a].parse(v)).toStrictEqual(v);
      expect(ok(a, { ...id, payUrl: "" })).toBe(false);
      expect(ok(a, { ...id, payUrl: "http://pay.example" })).toBe(false);
    }
  });

  test("an input says enough, and only one thing", () => {
    const refused: [InstanceAction, unknown][] = [
      ["users.provision", { email: "ann", name: "Ann", locale: "en" }],
      ["users.provision", { email: "ann@example.com", name: "Ann", locale: "pt" }],
      ["users.read", {}],
      ["users.read", { userId: "u", email: "ann@example.com" }],
      ["users.update", { userId: "u" }],
      ["users.activation_link", { userId: "u" }],
      ["teams.suspend", { teamId: "t", reason: "x".repeat(501) }],
      ["teams.suspend", { teamId: "t", payUrl: "http://pay.example" }],
      ["teams.close", { teamId: "t", graceDays: 366 }],
      ["teams.ceiling", { teamId: "t" }],
      ["teams.quota", { teamId: "t", quota: { cpuMillis: 1.5 } }],
      ["teams.quota", { teamId: "t", quota: { cores: 2 } }],
      ["apps.provision_template", { teamId: "t", templateSlug: "n8n", inputs: { key: "v" } }],
      ["ip.pool.set", { serverId: "s", address: "example.com", kind: "shared" }],
      ["ip.pool.set", { serverId: "s", address: "192.0.2.1", kind: "egress" }],
      ["ip.subnets.set", { serverId: "s", cidr: "192.0.2.1", use: "shared" }],
      ["ip.subnets.set", { serverId: "s", cidr: "192.0.2.0/29", use: "dedicated", teamId: "t" }],
      ["ip.history", {}],
      ["instance.teams.read", { limit: 201 }],
      ["abuse.search", { ip: "192.0.2.1", at: "yesterday", windowMinutes: 10 }],
      ["email.send", { to: "ann@example.com", subject: "a\r\nBcc: b@example.com", text: "x" }],
      ["hosting.settings.write", { op: "write" }],
      ["hosting.settings.write", { op: "write", cpuOvercommit: 33 }],
      ["hosting.settings.write", { op: "read", graceDays: 1 }],
      ["destinations.approve", { op: "list", origin: "https://billing.example" }],
      ["destinations.approve", { op: "remove", origin: "https://b.example", allowPrivate: true }],
    ];
    for (const [a, input] of refused)
      expect(ok(a, input) ? `${a} took ${JSON.stringify(input)}` : "refused").toBe("refused");
  });

  test("a quota has the ranges Deplo takes", () => {
    const ranges = {
      cpuMillis: [10, 1_024_000],
      memoryMb: [64, 16_777_216],
      pids: [16, 4_194_304],
      diskGb: [1, 1_048_576],
      bandwidthMbit: [1, 1_000_000],
      maxApps: [0, 100_000],
      maxDatabases: [0, 100_000],
      backupGb: [1, 1_048_576],
    };
    for (const [field, [min, max]] of Object.entries(ranges) as [string, [number, number]][]) {
      const takes = (v: unknown) => ok("teams.quota", { teamId: "t", quota: { [field]: v } });
      expect([field, takes(min), takes(max), takes(null)]).toEqual([field, true, true, true]);
      expect([field, takes(min - 1), takes(max + 1)]).toEqual([field, false, false]);
    }
  });

  test("an App's name and a search's window stop where Deplo's do", () => {
    const named = (n: number) =>
      ok("apps.provision_template", { teamId: "t", templateSlug: "n8n", name: "a".repeat(n) });
    expect([named(60), named(61)]).toEqual([true, false]);
    const window = (windowMinutes: number) =>
      ok("abuse.search", { ip: "192.0.2.1", at: "2026-12-25T10:00:00Z", windowMinutes });
    expect([window(1), window(1440), window(1441)]).toEqual([true, true, false]);
  });

  test("a destination is an https origin and nothing more", () => {
    const origin = (o: string) => ok("destinations.approve", { op: "approve", origin: o });
    expect(origin("https://billing.example")).toBe(true);
    for (const o of [
      "http://billing.example",
      "https://billing.example/",
      "https://billing.example/hook",
      "https://billing.example?x=1",
      "https://user:pass@billing.example",
      "https://Billing.example",
      "https://billing.example:443",
      "billing.example",
    ])
      expect(origin(o) ? o : "refused").toBe("refused");
  });

  // tsc checks these two: at run time they prove nothing about Deplo.
  test("types: a long action resolves to accepted, with the ids to follow", () => {
    const accepted = { accepted: true } as const;
    const closesAt = "2027-01-01T00:00:00Z";
    const long: Pick<
      InstanceOutputs,
      | `${"teams" | "apps"}.${"suspend" | "reactivate" | "close" | "cancel_close"}`
      | "ip.assign"
      | "ip.release"
    > = {
      "teams.suspend": accepted,
      "teams.reactivate": accepted,
      "teams.close": { ...accepted, closesAt },
      "teams.cancel_close": accepted,
      "apps.suspend": accepted,
      "apps.reactivate": accepted,
      "apps.close": { ...accepted, closesAt },
      "apps.cancel_close": accepted,
      "ip.assign": { ...accepted, assignmentId: "i" },
      "ip.release": accepted,
    };
    // @ts-expect-error what did not stop is in pendingStops
    void ((o: InstanceOutputs["teams.suspend"]) => o.failed);
    void long;
  });

  test("types: the reads say what the pages of the Hosting need", () => {
    const team: Pick<InstanceTeam, "ownerUserId"> = { ownerUserId: null };
    const app: Pick<InstanceApp, "serverId" | "status"> = { serverId: "s", status: "running" };
    const settings: HostingSettings = {
      graceDays: 7,
      connectionLogDays: 30,
      accessLogDays: 90,
      cpuOvercommit: 4,
      panelUrl: "https://panel.example",
      brandSet: true,
      appsZoneSet: false,
      emailSet: false,
    };
    const online: ServerCapacity["online"] = true;
    const variant: InstanceTemplate["variants"][number] = {
      slug: "v",
      name: "V",
      publishesPorts: true,
      inputs: [],
    };
    const sent: InstanceOutputs["users.activation_link"] = { sent: true, expiresAt: "2027-01-01" };
    const usage: TeamUsage = {
      quota: null,
      usage: null,
      backupBytes: 0,
      appCount: 1,
      databaseCount: 0,
      app: {
        cpuMillis: 1,
        memoryBytes: 2,
        diskBytes: 3,
        trafficInBytes: null,
        trafficOutBytes: null,
        sampledAt: null,
      },
    };
    void [team, app, settings, online, variant, sent, usage];
  });

  test("usage.read takes an App of the team, never an App alone", () => {
    expect(ok("usage.read", { teamId: "t", appId: "a", month: "previous" })).toBe(true);
    expect(ok("usage.read", { appId: "a" })).toBe(false);
  });

  test("instance.teams.read pages as every list does", () => {
    expect(instanceInputs["instance.teams.read"].parse({})).toEqual({ limit: 50, offset: 0 });
  });
});
