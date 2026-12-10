import { describe, expect, test } from "bun:test";
import {
  assertSafeOutbound,
  closedBreaker,
  cmpSemver,
  createHost,
  describeGrants,
  dueMinutes,
  frameDocument,
  inProcessRuntime,
  landing,
  memoryHostStore,
  mintContext,
  navigation,
  readContext,
  recordFault,
  sealer,
} from "../src/host/index.js";
import type { Core } from "../src/host/types.js";
import { type ManifestInput, parseManifest } from "../src/manifest/schema.js";
import { checksumsFile } from "../src/package/check.js";
import { generateSigningKey, signDepx } from "../src/package/sign.js";
import { writeDepx } from "../src/package/zip.js";
import { createClient } from "../src/v1/client.js";
import { defineWorker } from "../src/worker/index.js";
import { uptime } from "./fixtures.js";

const enc = new TextEncoder();
function depx(m: ManifestInput, extra: Record<string, string> = {}): Uint8Array {
  const files = new Map<string, Uint8Array>([
    ["manifest.json", enc.encode(JSON.stringify(m))],
    ["worker/index.mjs", enc.encode("export default {}")],
    ...Object.entries(extra).map(([k, v]) => [k, enc.encode(v)] as [string, Uint8Array]),
  ]);
  files.set("checksums.sha256", enc.encode(checksumsFile(files)));
  return writeDepx(files);
}
const base = (over: Partial<ManifestInput> = {}): ManifestInput => ({
  ...uptime(),
  ui: undefined,
  settings: undefined,
  permissions: [
    "apps.list",
    "apps.restart",
    "storage.write",
    "cron",
    "events.subscribe: app.down",
    "ui.slot: app.actions",
  ],
  schedules: [{ id: "check", cron: "*/5 * * * *" }],
  ...over,
});

const deplo = createClient((a, i) =>
  (
    globalThis as unknown as { __deplo: { call(a: string, i: unknown): Promise<unknown> } }
  ).__deplo.call(a, i),
);
const seen: string[] = [];
const badges: string[] = [];
const worker = defineWorker({
  onSchedule: { check: async () => (await deplo.call("apps.list", {})).length },
  onEvent: {
    "app.down": async (ctx) => seen.push((ctx.payload as { appId: string }).appId),
    "app.up": async () => deplo.call("apps.restart", { appId: "prj_1" }),
  },
  functions: {
    "uptime.add_check": async (ctx) => {
      if ((ctx.input as { crash?: boolean }).crash)
        throw Object.assign(new Error("boom"), { fault: true });
      return deplo.call("apps.restart", { appId: "prj_1" });
    },
    "uptime.set_channel": () => "ok",
    "uptime.pause_all": () => "ok",
  },
  slots: {
    "app.actions": () => ({
      kind: "actions",
      items: [
        { function: "uptime.add_check", label: "Restart" },
        { function: "uptime.pause_all", label: "Pause" },
      ],
    }),
  },
});

function setup(
  over: { can?: Core["can"]; target?: Core["target"]; frozen?: boolean; keys?: string[] } = {},
) {
  const alerts: string[] = [];
  const core: Core = {
    async run({ action, input, badge }) {
      if (action === "apps.list") return [];
      if (action === "apps.restart") {
        badges.push(`${badge.capability}:${(input as { appId: string }).appId}:${badge.userId}`);
        return { accepted: true };
      }
      throw new Error(`no ${action}`);
    },
    can: over.can ?? (async (_u, p) => p !== "manage_monitoring"),
    target: over.target,
    instance: async () => ({ url: "https://deplo.test", name: "Acme", locale: "it" }),
    frozen: async () => !!over.frozen,
    alert: async (a) => void alerts.push(a.title),
  };
  const store = memoryHostStore();
  const host = createHost({
    core,
    store,
    runtime: inProcessRuntime({ uptime: worker }),
    sealer: sealer("x"),
    deploVersion: "0.9.2",
    trustedKeys: over.keys,
  });
  return { host, store, alerts };
}

describe("the Extension Host", () => {
  test("install: checks, signature, grants in plain words, an update that asks more waits", async () => {
    const key = generateSigningKey();
    const { host, store } = setup({ keys: [key.publicKey] });
    const i = await host.install(depx(base()), "usr_admin");
    expect(i).toMatchObject({ slug: "uptime", verified: false, source: "upload", quotaMb: 25 });
    const [ddl] = await store.log.runs({ slug: "uptime" });
    expect(ddl).toMatchObject({ trigger: "install", userId: "usr_admin", mainAction: "install" });
    expect((await store.log.decisions(ddl?.id as string))[0]).toMatchObject({
      action: "db.migrate",
      target: "ext_uptime",
    });
    const signed = signDepx(depx(base({ version: "1.3.0" })), key.privateKey);
    expect((await host.update(signed)).verified).toBe(true);
    await expect(host.install(depx(base()))).rejects.toMatchObject({ code: "CONFLICT" });
    const more = await host.update(
      depx(base({ version: "1.4.0", permissions: [...base().permissions, "apps.stop"] })),
    );
    expect(more.pending).toEqual({ version: "1.4.0", added: ["apps.stop"] });
    expect((await host.registry.get("uptime"))?.version).toBe("1.3.0");
    expect((await host.confirm("uptime")).version).toBe("1.4.0");
    await expect(
      host.install(
        depx({
          ...base({ slug: "old-one", user_permissions: undefined, actions: undefined }),
          compat: { apiVersion: "v1", deploMin: "1.2.0", deploMax: null },
        }),
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(describeGrants(more.manifest)[0]?.says).toBeString();
    await host.uninstall("uptime");
    expect(await store.keys("")).toEqual([]);
  });

  test("a profile preinstalls signed, pinned extensions that only it can hold", async () => {
    const key = generateSigningKey();
    const { host } = setup({ keys: [key.publicKey] });
    const m = base({
      slug: "hosting-x",
      profile: "hosting",
      permissions: ["teams.provision"],
      schedules: undefined,
      user_permissions: undefined,
      actions: undefined,
    });
    const zip = signDepx(depx(m), key.privateKey);
    await expect(host.install(zip)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const sha = new Bun.CryptoHasher("sha256").update(zip).digest("hex");
    const pinned = {
      name: "hosting" as const,
      extensions: [{ slug: "hosting-x", version: "1.2.0", sha256: sha }],
    };
    expect((await host.preinstall(pinned, [zip]))[0]).toMatchObject({
      source: "profile",
      verified: true,
    });
    await expect(host.uninstall("hosting-x")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      host.preinstall(
        { ...pinned, extensions: [{ ...pinned.extensions[0], sha256: "0".repeat(64) }] as never },
        [zip],
      ),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
  });

  test("a click is the manifest plus the person; the badge carries one capability", async () => {
    const { host, store } = setup();
    await host.install(depx(base()));
    const caller = { user: { id: "usr_1", name: "Ada" }, teamId: "team_1" };
    expect(await host.call("uptime", "uptime.add_check", {}, caller)).toEqual({ accepted: true });
    expect(badges.at(-1)).toBe("control_apps:prj_1:usr_1");
    await expect(host.call("uptime", "uptime.pause_all", {}, caller)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const run = (await store.log.runs({ slug: "uptime" }))[0];
    expect(run).toMatchObject({ trigger: "ui", userId: "usr_1", mainAction: "uptime.add_check" });
    expect(
      (await store.log.decisions(run?.id as string)).map((d) => [
        d.action,
        d.decision,
        d.superficial,
      ]),
    ).toEqual([["apps.restart", "allow", false]]);
  });

  test("the team an action touches is the resource's own, and the person is judged there", async () => {
    const seenBy: unknown[] = [];
    const { host } = setup({
      target: async (_a, input) => ({
        teamId: (input as { appId: string }).appId === "prj_1" ? "team_2" : "team_1",
        appId: (input as { appId: string }).appId,
      }),
      can: async (_u, p, _t, resource) => {
        seenBy.push(resource);
        return p !== "manage_monitoring";
      },
    });
    await host.install(
      depx(base({ permissions: [...base().permissions, "events.subscribe: app.up"] })),
    );
    const caller = { user: { id: "usr_1", name: "Ada" }, teamId: "team_1" };
    await expect(host.call("uptime", "uptime.add_check", {}, caller)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // No person: the extension switched off for team_2 cannot touch its App from team_1's event.
    await host.registry.setTeams("uptime", ["team_1"]);
    const up = { teamId: "team_1", appId: "prj_9", appName: "web", downForMs: 1 };
    expect(await host.emit("app.up", up)).toEqual({ delivered: [], failed: ["uptime"] });
    await host.registry.setTeams("uptime", "all");
    expect(await host.emit("app.up", up)).toEqual({ delivered: ["uptime"], failed: [] });
    await host.call("uptime", "uptime.add_check", {}, { ...caller, teamId: "team_2" });
    expect(seenBy.at(-1)).toEqual({ teamId: "team_2", appId: "prj_1" });
  });

  test("cron under a lease, events to subscribers, slots filtered by the person", async () => {
    const { host } = setup();
    await host.install(depx(base()));
    expect((await host.tick(new Date("2026-12-10T10:05:00Z"))).fired).toEqual(["uptime:check"]);
    expect((await host.tick(new Date("2026-12-10T10:06:00Z"))).fired).toEqual([]);
    await expect(
      host.emit("app.down", { teamId: "t", appId: "prj_9", appName: "web", since: "x" }),
    ).resolves.toEqual({ delivered: ["uptime"], failed: [] });
    expect(seen).toContain("prj_9");
    await expect(host.emit("app.down", { teamId: "t" })).rejects.toMatchObject({
      code: "BAD_INPUT",
    });
    const slots = await host.slot(
      "app.actions",
      { teamId: "t", appId: "prj_1" },
      { user: { id: "u", name: "U" }, teamId: "t" },
    );
    expect(slots[0]?.content).toEqual({
      kind: "actions",
      items: [{ function: "uptime.add_check", label: "Restart", sensitive: false }],
    });
    const frozen = setup({ frozen: true });
    await frozen.host.install(depx(base()));
    expect((await frozen.host.tick(new Date("2026-12-10T10:05:00Z"))).fired).toEqual([]);
  });

  test("five faults open the breaker, alert once, and a person closes it", async () => {
    let s = closedBreaker();
    let opened = 0;
    for (let k = 0; k < 5; k++) {
      const r = recordFault(s, 1000 + k, "crash");
      s = r.state;
      opened += Number(r.opened);
    }
    expect(opened).toBe(1);
    expect(s.openUntil).toBe(1004 + 60_000);
    expect(recordFault({ ...s, faults: [1, 2, 3, 4] }, 5, "x").state.openUntil).toBe(
      5 + 5 * 60_000,
    );
    const { host, alerts, store } = setup();
    await host.install(depx(base()));
    await store.set(
      "breaker:uptime",
      JSON.stringify({ ...closedBreaker(), openUntil: Date.now() + 60_000 }),
    );
    await expect(
      host.call("uptime", "uptime.add_check", {}, { user: { id: "u", name: "U" }, teamId: null }),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await host.resetBreaker("uptime");
    expect((await host.breaker("uptime")).open).toBe(false);
    expect(alerts).toEqual([]);
  });

  test("cron minutes, outbound checks, the Shell's token and navigation", async () => {
    expect(
      dueMinutes(
        "0 9 * * 1-5",
        new Date("2026-12-11T08:00:00Z"),
        new Date("2026-12-14T10:00:00Z"),
      ).map((d) => d.toISOString()),
    ).toEqual(["2026-12-11T09:00:00.000Z", "2026-12-14T09:00:00.000Z"]);
    const policy = (ips: string[], privateAllowed: string[] = []) => ({
      privateAllowed,
      denied: ["172.30.0.0/16"],
      resolve: async () => ips,
    });
    await expect(
      assertSafeOutbound("https://a.test", policy(["93.184.216.34"])),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeOutbound("http://a.test", policy(["93.184.216.34"])),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(assertSafeOutbound("https://a.test", policy(["10.0.0.5"]))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      assertSafeOutbound("https://a.test", policy(["::ffff:127.0.0.1"])),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      assertSafeOutbound("https://a.test", policy(["10.0.0.5"], ["a.test"])),
    ).resolves.toBeInstanceOf(URL);
    await expect(
      assertSafeOutbound("https://a.test", policy(["172.30.0.2"], ["a.test"])),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const t = mintContext("k", { slug: "uptime", userId: "u", teamId: "t" }, 0);
    expect(readContext("k", t, 1000)).toMatchObject({ slug: "uptime", userId: "u" });
    expect(() => readContext("k", t, 11 * 60_000)).toThrow();
    expect(() => readContext("other", t, 0)).toThrow();

    const { host } = setup({ can: async (_u, p) => p === "view_users" });
    const staff = parseManifest(
      base({
        slug: "staffy",
        user_permissions: undefined,
        actions: undefined,
        ui: {
          entry: "dist/i.mjs",
          area: "instance",
          home: "/clients",
          pages: [
            { path: "/", title: "Home", permission: "manage_users" },
            { path: "/clients", title: "Clients", permission: "view_users" },
          ],
        },
      }),
    );
    await host.install(
      depx(staff, {
        "dist/i.mjs": "export default {}",
        "locales/en.json": JSON.stringify({ messages: { hi: "Hello", bye: "Bye" } }),
        "locales/it.json": JSON.stringify({ messages: { hi: "Ciao" } }),
      }),
    );
    // The page gets the messages, Italian over English, never the file around them.
    expect(await host.messages("staffy", "it")).toEqual({ hi: "Ciao", bye: "Bye" });
    const frame = await frameDocument(host, "staffy", "https://assets.acme.com/ext/staffy/");
    expect(frame.body).toContain('src="https://assets.acme.com/ext/staffy/dist/i.mjs"');
    expect(frame.headers["content-security-policy"]).toContain(
      "script-src https://assets.acme.com",
    );
    expect((await navigation(host, "instance", "u", null))[0]?.pages.map((p) => p.path)).toEqual([
      "/clients",
    ]);
    expect(await landing(host, "u")).toBe("/extensions/staffy/clients");
  });
});

test("a canary of the minimum version installs a package asking for X-0", () => {
  expect(cmpSemver("0.9.0-canary.7", "0.9.0-0")).toBeGreaterThan(0);
  expect(cmpSemver("0.9.0-canary.7", "0.9.0")).toBeLessThan(0);
  expect(cmpSemver("0.8.9", "0.9.0-0")).toBeLessThan(0);
});
