import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  compareSemver,
  DEPLO_CAPABILITIES,
  EVENTS,
  EXTENSION_ACTIONS,
  FETCH_LIMITS,
  hostInputs,
  NEVER_GRANTED,
  parseManifest,
  readAction,
  SENSITIVE_EVENTS,
  storageInputs,
  webhookAnswer,
  writeInputs,
} from "../src/manifest/index.js";
import { checkPackage } from "../src/package/index.js";
import { exampleManifest } from "./fixtures.js";

type M = ReturnType<typeof exampleManifest> & Record<string, unknown>;

function errors(change: (m: M) => void): string[] {
  const m = exampleManifest() as M;
  change(m);
  const r = parseManifest(m);
  return r.ok ? [] : r.errors;
}
const fails = (change: (m: M) => void, match: RegExp) =>
  expect(errors(change).join("\n")).toMatch(match);

describe("catalog", () => {
  test("mirrors Deplo's counts and never grants a capability it lacks", () => {
    expect(EXTENSION_ACTIONS).toHaveLength(55);
    expect(DEPLO_CAPABILITIES).toHaveLength(46);
    for (const c of NEVER_GRANTED) expect(DEPLO_CAPABILITIES).toContain(c);
  });
});

describe("writeInputs", () => {
  const ok = (action: keyof typeof writeInputs, input: unknown) =>
    writeInputs[action].safeParse(input).success;

  test("names only catalog actions", () => {
    for (const a of Object.keys(writeInputs))
      expect(EXTENSION_ACTIONS as readonly string[]).toContain(a);
  });

  test("takes the inputs of Deplo's MCP tools, strictly", () => {
    expect(ok("folders.create", { name: "a", parentId: "fld_1", color: "#fff" })).toBe(true);
    expect(ok("folders.organize", { id: "fld_1", parentId: null })).toBe(true);
    expect(ok("folders.organize", { id: "fld_1" })).toBe(false);
    expect(ok("folders.delete", { id: "fld_1" })).toBe(true);
    expect(ok("folders.delete", { id: "fld_1", deleteApps: true })).toBe(false);
    expect(ok("projects.delete", { id: "prc_1", deleteApps: false })).toBe(false);
    expect(ok("projects.create", { name: "a", extra: 1 })).toBe(false);
    expect(ok("projects.organize", { id: "prc_1", color: null })).toBe(true);
    expect(ok("environments.manage", { op: "create", projectId: "prc_1", name: "qa" })).toBe(true);
    expect(ok("environments.manage", { op: "update", id: "environ_1", makeDefault: true })).toBe(
      true,
    );
    expect(ok("environments.manage", { op: "update", id: "environ_1" })).toBe(false);
    expect(ok("environments.manage", { op: "delete", id: "environ_1" })).toBe(true);
    expect(ok("environments.manage", { op: "drop", id: "environ_1" })).toBe(false);
  });

  test("the app lifecycle opens no more than its permission says", () => {
    const image = { name: "web", source: "DOCKER_IMAGE", dockerImage: "nginx:alpine" };
    expect(ok("apps.create", { ...image, environmentId: "environ_1" })).toBe(true);
    expect(ok("apps.create", { ...image, source: "COMPOSE" })).toBe(false);
    expect(ok("apps.create", { ...image, compose: "services: {}" })).toBe(false);
    expect(ok("apps.create", { ...image, env: [] })).toBe(false);
    expect(ok("apps.configure", { appId: "prj_1", autoDeploy: false })).toBe(true);
    expect(ok("apps.configure", { appId: "prj_1", healthCheck: null })).toBe(true);
    expect(ok("apps.configure", { appId: "prj_1" })).toBe(false);
    for (const field of ["consoleEnabled", "deployHookEnabled", "composeUpArgs", "volumes"])
      expect(ok("apps.configure", { appId: "prj_1", [field]: true })).toBe(false);
    expect(ok("apps.move", { appId: "prj_1" })).toBe(true);
    expect(ok("apps.move", { appId: "prj_1", folderId: "fld_1" })).toBe(true);
    expect(ok("apps.move", { appId: "prj_1", folderId: "fld_1", projectId: "prc_1" })).toBe(false);
    expect(ok("apps.move", { appId: "prj_1", teamId: "team_2" })).toBe(false);
    expect(ok("apps.deploy.cancel", { id: "dpl_1" })).toBe(true);
    expect(ok("apps.deploy.cancel", { appId: "prj_1" })).toBe(true);
    expect(ok("apps.deploy.cancel", { id: "dpl_1", appId: "prj_1" })).toBe(false);
    expect(ok("apps.deploy.cancel", { all: true })).toBe(false);
    expect(ok("apps.rollback", { deploymentId: "dpl_1" })).toBe(true);
    for (const a of [
      "apps.delete",
      "apps.deploy",
      "apps.redeploy",
      "apps.start",
      "apps.stop",
    ] as const)
      expect(ok(a, { appId: "prj_1" })).toBe(true);
    expect(ok("apps.restart", { appId: "prj_1", force: true })).toBe(false);
  });

  test("the rest of the app opens no more than its permission says", () => {
    const appId = "prj_1";
    expect(ok("domains.write", { op: "add", appId, name: "a.example.com", port: 80 })).toBe(true);
    expect(ok("domains.write", { op: "add", appId, name: "a.example.com", tunnel: true })).toBe(
      false,
    );
    expect(ok("domains.write", { op: "update", id: "dom_1", securityHeaders: false })).toBe(true);
    expect(ok("domains.write", { op: "update", id: "dom_1" })).toBe(false);
    expect(ok("domains.write", { op: "update", id: "dom_1", middlewares: ["x"] })).toBe(false);
    expect(ok("domains.write", { op: "verify", id: "dom_1" })).toBe(true);
    expect(ok("domains.write", { op: "primary", id: "dom_1" })).toBe(true);
    expect(ok("domains.delete", { id: "dom_1" })).toBe(true);

    expect(ok("apps.env.write", { op: "set", appId, key: "K", value: "v" })).toBe(true);
    expect(ok("apps.env.write", { op: "set", appId, key: "K", value: "v", targets: [] })).toBe(
      false,
    );
    expect(ok("apps.env.write", { op: "note", id: "env_1" })).toBe(true);
    expect(ok("apps.env.write", { op: "import", appId, blob: "A=1" })).toBe(true);
    expect(ok("apps.env.write", { op: "reveal", appId })).toBe(false);
    expect(ok("apps.env.delete", { id: "env_1" })).toBe(true);
    expect(ok("apps.env.delete", { appId, key: "K" })).toBe(false);

    const login = { appId, username: "u", password: "p" };
    expect(ok("apps.basic_auth.write", { op: "add", ...login })).toBe(true);
    expect(ok("apps.basic_auth.write", { op: "update", id: "bau_1", password: "p" })).toBe(true);
    expect(ok("apps.basic_auth.write", { op: "remove", id: "bau_1" })).toBe(true);
    expect(ok("apps.basic_auth.write", { op: "reveal", id: "bau_1" })).toBe(false);

    const job = { appId, name: "n", command: "true", schedule: "0 0 * * *" };
    expect(ok("apps.crons.manage", { op: "create", ...job })).toBe(true);
    expect(ok("apps.crons.manage", { op: "create", ...job, kind: "database" })).toBe(false);
    expect(ok("apps.crons.manage", { op: "update", id: "cron_1", enabled: false })).toBe(true);
    expect(ok("apps.crons.manage", { op: "update", id: "cron_1" })).toBe(false);
    for (const op of ["delete", "run", "cancel"])
      expect(ok("apps.crons.manage", { op, id: "cron_1" })).toBe(true);
    expect(ok("apps.crons.manage", { op: "switch", appId, enabled: true })).toBe(true);

    expect(ok("apps.previews.manage", { op: "settings", appId, enabled: false })).toBe(true);
    expect(ok("apps.previews.manage", { op: "settings", appId })).toBe(false);
    expect(ok("apps.previews.manage", { op: "deploy", appId, prNumber: 7 })).toBe(true);
    for (const op of ["redeploy", "approve", "destroy"])
      expect(ok("apps.previews.manage", { op, id: "prv_1" })).toBe(true);
    expect(ok("apps.previews.manage", { op: "env", appId, key: "K" })).toBe(false);

    expect(ok("apps.security.ignore", { op: "ignore", appId, vulnIds: ["CVE-1"], days: 30 })).toBe(
      true,
    );
    expect(ok("apps.security.ignore", { op: "ignore", appId, vulnIds: ["CVE-1"], days: 7 })).toBe(
      false,
    );
    expect(ok("apps.security.ignore", { op: "unignore", appId, vulnIds: ["CVE-1"] })).toBe(true);
    expect(
      ok("apps.security.ignore", { op: "ignore", databaseId: "db_1", vulnIds: ["CVE-1"] }),
    ).toBe(false);
  });

  test("databases, backups and the consoles open no more than their permission says", () => {
    const databaseId = "db_1";
    expect(ok("apps.console", { appId: "prj_1", command: "ls", target: "web-1" })).toBe(true);
    expect(ok("apps.console", { appId: "prj_1", command: "" })).toBe(false);
    expect(ok("apps.console", { appId: "prj_1", command: "ls", tty: true })).toBe(false);

    const db = { name: "cache", type: "redis", version: "7" };
    expect(ok("databases.create", db)).toBe(true);
    expect(ok("databases.create", { ...db, type: "clickhouse" })).toBe(false);
    expect(ok("databases.create", { ...db, password: "p" })).toBe(false);
    expect(ok("databases.create", { ...db, exposedPublicly: true, exposedPort: 6379 })).toBe(false);
    expect(ok("databases.configure", { databaseId, name: "c", resources: { memoryMb: 256 } })).toBe(
      true,
    );
    expect(ok("databases.configure", { databaseId, environmentId: null })).toBe(true);
    expect(ok("databases.configure", { databaseId })).toBe(false);
    for (const field of [{ exposedPublicly: true }, { exposedPort: 6000 }, { serverId: "srv_1" }])
      expect(ok("databases.configure", { databaseId, ...field })).toBe(false);
    expect(ok("databases.configure", { databaseId, password: "p" })).toBe(false);
    for (const a of [
      "databases.start",
      "databases.stop",
      "databases.restart",
      "databases.delete",
    ] as const) {
      expect(ok(a, { databaseId })).toBe(true);
      expect(ok(a, { id: databaseId })).toBe(false);
    }
    expect(ok("databases.delete", { databaseId, force: true })).toBe(false);
    expect(ok("databases.console", { databaseId, command: "redis-cli ping" })).toBe(true);

    const plan = { name: "nightly", destinationId: "dst_1", schedule: "0 3 * * *" };
    expect(ok("backups.schedule.write", { op: "create", ...plan, databaseId })).toBe(true);
    expect(ok("backups.schedule.write", { op: "create", ...plan })).toBe(false);
    expect(
      ok("backups.schedule.write", { op: "create", ...plan, databaseId, appId: "prj_1" }),
    ).toBe(false);
    expect(ok("backups.schedule.write", { op: "update", id: "bkp_1", ...plan })).toBe(true);
    expect(ok("backups.schedule.write", { op: "update", id: "bkp_1", name: "n" })).toBe(false);
    expect(ok("backups.schedule.write", { op: "switch", id: "bkp_1", enabled: false })).toBe(true);
    expect(ok("backups.schedule.write", { op: "delete", id: "bkp_1" })).toBe(true);
    expect(ok("backups.delete", { runId: "brun_1" })).toBe(true);
    expect(ok("backups.delete", { targetId: databaseId, targetKind: "database" })).toBe(false);
    expect(ok("backups.run", { databaseId, destinationId: "dst_1" })).toBe(true);
    expect(ok("backups.run", { scheduleId: "bkp_1" })).toBe(true);
    expect(ok("backups.run", { databaseId })).toBe(false);
    expect(ok("backups.run", { scheduleId: "bkp_1", destinationId: "dst_1" })).toBe(false);
    expect(ok("backups.run", { databaseId, appId: "prj_1", destinationId: "dst_1" })).toBe(false);
    expect(ok("backups.restore", { runId: "brun_1" })).toBe(true);
    expect(Object.keys(writeInputs)).not.toContain("servers.manage");
  });
});

describe("channels and registries", () => {
  const ok = (action: keyof typeof writeInputs, input: unknown) =>
    writeInputs[action].safeParse(input).success;

  test("take the inputs of Deplo's MCP tools, with the alerts named as events", () => {
    const channel = { kind: "slack", enabled: true, url: "https://hooks.slack.com/x" };
    const save = { op: "create", ...channel, events: ["deployment.failed"] };
    expect(ok("notifications.manage", save)).toBe(true);
    expect(ok("notifications.manage", { ...save, events: ["deployment_failed"] })).toBe(false);
    expect(ok("notifications.manage", { ...save, op: "update" })).toBe(false);
    expect(ok("notifications.manage", { op: "test", id: "chan_1" })).toBe(true);
    const login = { name: "r", type: "ghcr", username: "u", password: "p" };
    expect(ok("registries.manage", { op: "add", ...login })).toBe(true);
    expect(ok("registries.manage", { op: "add", ...login, type: "ecr" })).toBe(false);
    expect(ok("registries.manage", { op: "delete", id: "reg_1" })).toBe(true);
    expect(ok("monitoring.manage", { op: "read" })).toBe(true);
    expect(ok("monitoring.manage", { op: "switch", enabled: false })).toBe(true);
    expect(ok("monitoring.manage", { op: "switch" })).toBe(false);
  });
});

describe("hostInputs", () => {
  const url = "https://hooks.example/x";
  const fetchOk = (input: unknown) => hostInputs["net.fetch"].safeParse(input).success;

  test("net.fetch is https only and leaves the connection's headers to Deplo", () => {
    expect(hostInputs["net.fetch"].parse({ url })).toEqual({ url, method: "GET" });
    expect(fetchOk({ url: "http://hooks.example/x" })).toBe(false);
    expect(fetchOk({ url, headers: { authorization: "Bearer x" } })).toBe(true);
    for (const h of ["Host", "Content-Length", "Transfer-Encoding", "Proxy-Authorization"])
      expect(fetchOk({ url, headers: { [h]: "x" } })).toBe(false);
    expect(fetchOk({ url, headers: { "x-a": "a\r\nhost: evil" } })).toBe(false);
    expect(fetchOk({ url, method: "POST", body: "è".repeat(FETCH_LIMITS.requestBytes / 2) })).toBe(
      true,
    );
    expect(
      fetchOk({ url, method: "POST", body: "è".repeat(FETCH_LIMITS.requestBytes / 2 + 1) }),
    ).toBe(false);
  });

  test("a badge names a slot, an app and a short label, or null to remove it", () => {
    const badge = { label: "Down", tone: "error" };
    const set = (b: unknown) =>
      hostInputs["ui.slot"].safeParse({ slot: "app.sidebar", appId: "prj_1", badge: b }).success;
    expect([set(badge), set(null), set({ ...badge, html: "x" }), set({ label: "" })]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  test("a slot takes only its own resource, and no more than it has room for", () => {
    const ok = (input: object) =>
      hostInputs["ui.slot"].safeParse({ badge: null, ...input }).success;
    const chip = (n: number) => ({ label: "x".repeat(n) });
    const on = { slot: "deployment.details", deploymentId: "dpl_1" };
    const row = { label: "Size", value: "12 MB" };
    const point = { at: 1, value: 2 };
    expect(ok({ ...on, badge: chip(20), rows: Array(4).fill(row) })).toBe(true);
    expect(ok({ ...on, rows: Array(5).fill(row) })).toBe(false);
    expect(ok({ ...on, badge: chip(21) })).toBe(false);
    expect(ok({ ...on, badge: { label: `ui.${"x".repeat(30)}` } })).toBe(true);
    expect(ok({ ...on, appId: "prj_1" })).toBe(false);
    expect(ok({ slot: "deployment.details", appId: "prj_1" })).toBe(false);
    expect(ok({ ...on, points: [point] })).toBe(false);
    expect(ok({ slot: "app.monitoring", appId: "a", points: Array(121).fill(point) })).toBe(false);
    expect(ok({ slot: "app.page", appId: "a", badge: chip(3) })).toBe(false);
    expect(ok({ slot: "search" })).toBe(false);
  });
});

test("every sensitive event is an event, and the names are unique", () => {
  for (const e of SENSITIVE_EVENTS) expect(EVENTS).toContain(e);
  expect(new Set(EVENTS).size).toBe(51);
  expect(EVENTS).toContain("app.state_changed");
  expect(EVENTS).toContain("team.state_changed");
  expect(EVENTS).toContain("team.usage_high");
  expect(EVENTS).toContain("server.ip_ports_not_moved");
  expect(SENSITIVE_EVENTS).toHaveLength(16);
});

describe("parseManifest", () => {
  test("accepts the full example of extension-package.md §3", () => {
    expect(parseManifest(exampleManifest())).toMatchObject({ ok: true });
  });

  test("a package made for the 0.13.0 still validates unchanged", () => {
    const zip = readFileSync(new URL("../examples/debug/debug-0.9.0.depx", import.meta.url));
    // The package of 2026-12-22, not one packed again since.
    expect(createHash("sha256").update(zip).digest("hex")).toBe(
      "b41cb34e9b13dbd4e308cb6563025c988c25c2f92b3044595053d8cc563038aa",
    );
    const r = checkPackage(new Uint8Array(zip), { deploVersion: null });
    if (!r.ok) throw new Error(r.message);
    const json = JSON.parse(new TextDecoder().decode(r.contents.get("manifest.json")));
    expect(r.manifest).toEqual(json);
    expect(json.slug).toBe("debug");
  });

  test("an unknown field is an error, at the top and nested", () => {
    fails((m) => {
      m.colour = "red";
    }, /colour/);
    fails((m) => {
      (m.worker as Record<string, unknown>).threads = 2;
    }, /threads/);
  });

  test("provides is rejected in v1", () =>
    fails((m) => {
      m.provides = [];
    }, /provides is not supported/));

  test("identity: slug, strict semver, schemaVersion and apiVersion", () => {
    fails((m) => {
      m.slug = "Up";
    }, /slug/);
    fails((m) => {
      m.version = "1.2";
    }, /version/);
    fails((m) => {
      m.version = "1.2.0+build.1";
    }, /version/);
    fails((m) => {
      (m as Record<string, unknown>).schemaVersion = 2;
    }, /schemaVersion/);
    fails((m) => {
      (m.compat as Record<string, unknown>).apiVersion = "v2";
    }, /apiVersion/);
    fails((m) => {
      m.compat.deploMax = "0.8.0";
    }, /deploMax is lower/);
  });

  test("permissions must come from the catalog, parametrized ones with a parameter", () => {
    fails((m) => m.permissions.push("apps.teleport"), /unknown permission "apps.teleport"/);
    fails((m) => m.permissions.push("net.fetch"), /needs a parameter/);
    fails((m) => m.permissions.push("cron: daily"), /takes no parameter/);
    fails((m) => m.permissions.push("net.fetch: https://evil.example/x"), /not a host name/);
    fails((m) => m.permissions.push("apps.list"), /listed twice/);
    fails(
      (m) => m.permissions.push("net.fetch.configurable: target"),
      /url setting named "target"/,
    );
  });

  test("a configurable destination points at a url setting", () => {
    const m = exampleManifest() as M;
    m.permissions.push("net.fetch.configurable: target");
    (m.settings as Record<string, unknown>).target = { type: "url", label: "Target" };
    expect(parseManifest(m).ok).toBe(true);
  });

  test("at most five outbound destinations", () =>
    fails((m) => {
      for (const h of ["a.example", "b.example", "c.example", "d.example", "e.example"])
        m.permissions.push(`net.fetch: ${h}`);
    }, /at most 5 outbound/));

  test("a NEVER_GRANTED capability is refused as a permission and as an action's permission", () => {
    fails((m) => m.permissions.push("manage_members"), /"manage_members" is never granted/);
    fails((m) => {
      m.actions["uptime.invite"] = "manage_tokens";
    }, /"manage_tokens" is never granted/);
  });

  test("user permissions carry the ext.<slug>. prefix and actions point at something real", () => {
    fails((m) => {
      m.user_permissions[0] = { ...m.user_permissions[0], name: "ext.other.add_check" } as never;
    }, /must start with "ext.uptime."/);
    fails((m) => {
      m.actions["uptime.x"] = "ext.uptime.nothing";
    }, /neither a declared user permission nor a Deplo capability/);
    fails((m) => {
      m.user_permissions[0] = { ...m.user_permissions[0], name: "ext.uptime.*" } as never;
    }, /ext.<slug>.<function>/);
  });

  test("a function names its resource only through a resource-reach user permission", () => {
    const m = exampleManifest() as M;
    const entry = { permission: "ext.uptime.add_check", resource: { app: "appId" } };
    (m.actions as Record<string, unknown>)["uptime.add_check"] = entry;
    expect(parseManifest(m).ok).toBe(true);
    const set = (e: unknown) => (m: M) => {
      (m.actions as Record<string, unknown>)["uptime.add_check"] = e;
    };
    fails(set({ ...entry, resource: {} }), /exactly one of app, database, project/);
    fails(set({ ...entry, resource: { app: "input.appId" } }), /plain identifier/);
    fails(set({ ...entry, resource: { app: "appId" }, extra: 1 }), /extra/);
    fails(
      set({ permission: "ext.uptime.manage_slack", resource: { app: "appId" } }),
      /reach "team"/,
    );
    fails(set({ permission: "manage_monitoring", resource: { app: "appId" } }), /Deplo capability/);
  });

  test("readAction reads both forms of an actions entry", () => {
    expect(readAction("view")).toEqual({ permission: "view" });
    expect(readAction({ permission: "ext.a.b" })).toEqual({ permission: "ext.a.b" });
    expect(readAction({ permission: "ext.a.b", resource: { database: "dbId" } })).toEqual({
      permission: "ext.a.b",
      resource: { kind: "database", field: "dbId" },
    });
  });

  test("at most ten schedules", () => {
    const m = exampleManifest();
    const some = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `s${i}`, cron: "* * * * *" }));
    m.schedules = some(10);
    expect(parseManifest(m).ok).toBe(true);
    m.schedules = some(11);
    expect(parseManifest(m).ok).toBe(false);
  });

  test("schedules need cron, five fields and unique ids", () => {
    fails((m) => {
      m.permissions = m.permissions.filter((p) => p !== "cron");
    }, /need the "cron" permission/);
    fails((m) => {
      m.schedules = [{ id: "check", cron: "*/10 * * * * *" }];
    }, /five-field/);
    fails((m) => {
      m.schedules.push({ id: "check", cron: "0 * * * *" });
    }, /declared twice/);
  });

  test("a cron Deplo could never run is refused", () => {
    const cron = (value: string) => {
      const m = exampleManifest();
      m.schedules = [{ id: "check", cron: value }];
      return parseManifest(m).ok;
    };
    for (const good of ["*/5 * * * *", "0,30 9-17 1/2 jan-Mar mon,7", "59 23 31 12 0"])
      expect([good, cron(good)]).toEqual([good, true]);
    for (const bad of ["60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8"])
      expect([bad, cron(bad)]).toEqual([bad, false]);
    for (const bad of ["foo * * * *", "*/0 * * * *", "5-1 * * * *", "1-2-3 * * * *", "1, * * * *"])
      expect([bad, cron(bad)]).toEqual([bad, false]);
  });

  test("limits: worker memory and timeout, storage quota", () => {
    fails((m) => {
      m.worker.memoryLimitMb = 65;
    }, /memoryLimitMb/);
    fails((m) => {
      m.worker.timeoutMs = 10001;
    }, /timeoutMs/);
    fails((m) => {
      m.storage.quotaMb = 101;
    }, /quotaMb/);
  });
});

describe("webhooks that answer, instance pages and approved destinations", () => {
  const staff = {
    name: "ext.uptime.view_overview",
    label: "See the overview",
    reach: "instance",
    defaults: { owner: false, member: false, viewer: false },
  };

  test("public needs a profile, sync does not", () => {
    const hook = (entry: object, profile?: string) =>
      errors((m) => {
        m.webhooks = [{ id: "billing", label: "Billing", ...entry }];
        if (profile) m.profile = profile;
      }).join("\n");
    expect(hook({ sync: true })).toBe("");
    expect(hook({ sync: false, public: false })).toBe("");
    expect(hook({ sync: true, public: true })).toMatch(
      /webhooks.0.public: a public webhook is only for an extension of the hosting profile/,
    );
    expect(hook({ sync: true, public: true }, "hosting")).toBe("");
  });

  test("an answer with set-cookie, location or x-deplo-* is refused", () => {
    const takes = (headers: Record<string, string>) =>
      webhookAnswer.safeParse({ status: 200, headers }).success;
    for (const h of [
      "content-type",
      "Cache-Control",
      "retry-after",
      "www-authenticate",
      "etag",
      "x-request-id",
    ])
      expect(takes({ [h]: "1" }) ? h : "refused").toBe(h);
    for (const h of [
      "set-cookie",
      "Set-Cookie",
      "location",
      "x-deplo-team",
      "X-Deplo-Team",
      "x-middleware-next",
      "X-Middleware-Rewrite",
      "x-accel-redirect",
      "x-sendfile",
      "X-Sendfile-Type",
      "content-security-policy",
      "x-",
      "x-a b",
    ])
      expect(takes({ [h]: "1" }) ? h : "refused").toBe("refused");
    expect(takes({ "x-a": "1\r\nset-cookie: a=b" })).toBe(false);
  });

  test("an answer has at most 20 headers, each once whatever its case", () => {
    const takes = (names: string[]) =>
      webhookAnswer.safeParse({
        status: 200,
        headers: Object.fromEntries(names.map((n) => [n, "1"])),
      }).success;
    const many = Array.from({ length: 21 }, (_, i) => `x-h${i}`);
    expect(takes(many.slice(1))).toBe(true);
    expect(takes(many)).toBe(false);
    expect(takes(["Content-Type", "content-type"])).toBe(false);
  });

  test("an answer with status 204, 205 or 304 has no body, not even an empty one", () => {
    for (const status of [204, 205, 304]) {
      expect(webhookAnswer.safeParse({ status, headers: { etag: "1" } }).success).toBe(true);
      for (const body of ["", "x"])
        expect(webhookAnswer.safeParse({ status, body }).success).toBe(false);
    }
  });

  test("an answer has a status from 200 to 599 and is at most 1 MB as JSON", () => {
    const takes = (answer: unknown) => webhookAnswer.safeParse(answer).success;
    expect(takes({ status: 200 })).toBe(true);
    for (const status of [199, 600, 200.5, "200", undefined]) expect(takes({ status })).toBe(false);
    // What Deplo counts: the characters of the whole answer as JSON, escapes included.
    const room = 1024 * 1024 - JSON.stringify({ status: 200, body: "" }).length;
    expect(takes({ status: 200, body: "a".repeat(room) })).toBe(true);
    expect(takes({ status: 200, body: "a".repeat(room + 1) })).toBe(false);
    expect(takes({ status: 200, body: '"'.repeat(room / 2 + 1) })).toBe(false);
    expect(takes({ status: 200, headers: { etag: "1" }, body: "a".repeat(room) })).toBe(false);
    expect(takes({ status: 200, body: { ok: true } })).toBe(false);
    expect(takes({ status: 200, cookies: [] })).toBe(false);
    expect(takes(null)).toBe(false);
  });

  test("an instance page needs a function of reach instance", () => {
    const page = (change: (m: M) => void = () => {}) =>
      errors((m) => {
        m.ui.pages.push({ path: "/staff", title: "Staff", area: "instance" } as never);
        change(m);
      }).join("\n");
    expect(page()).toMatch(/ui.pages.1.area: an instance page needs a function/);
    expect(page((m) => m.user_permissions.push(staff))).toMatch(/needs a function/);
    expect(
      page((m) => {
        m.user_permissions.push(staff);
        m.actions["uptime.staff"] = staff.name;
      }),
    ).toBe("");
    expect(
      errors((m) => {
        Object.assign(m.ui.pages[0] as object, { area: "team" });
      }).join("\n"),
    ).toMatch(/ui.pages.0.area/);
  });

  test("a page is not both of the team and of the instance, in either order", () => {
    const twice = (...pages: object[]) =>
      errors((m) => {
        m.user_permissions.push(staff);
        m.actions["uptime.staff"] = staff.name;
        Object.assign(m.ui, { pages });
      }).join("\n");
    const team = { path: "/", title: "Uptime" };
    const instance = { path: "/", title: "Staff", area: "instance" };
    for (const pages of [
      [team, instance],
      [instance, team],
      [instance, instance],
    ])
      expect(twice(...pages)).toMatch(/ui.pages.1.path: page "\/" is declared twice/);
    // The 0.13.0 took this one.
    expect(twice(team, team)).toBe("");
  });

  test("a slot cannot open an instance page", () => {
    const slot = (open: (m: M) => void) =>
      errors((m) => {
        m.user_permissions.push(staff);
        m.actions["uptime.staff"] = staff.name;
        m.ui.pages.push({ path: "/staff", title: "Staff", area: "instance" } as never);
        open(m);
      }).join("\n");
    expect(
      slot((m) => {
        m.slots["app.sidebar"].page = "/staff";
      }),
    ).toMatch(/"\/staff" is an instance page: a slot opens only pages of the team/);
    expect(
      slot((m) => m.slots["app.sidebar"].actions.push({ label: "x", page: "/staff" } as never)),
    ).toMatch(/slots.app.sidebar.actions.1.page: "\/staff" is an instance page/);
  });

  test("net.fetch.approved needs a profile and is not one of the 5 destinations", () => {
    fails(
      (m) => m.permissions.push("net.fetch.approved"),
      /"net.fetch.approved" is only for an extension of the hosting profile/,
    );
    const five = (m: M) => {
      m.profile = "hosting";
      for (const h of ["a.example", "b.example", "c.example", "d.example"])
        m.permissions.push(`net.fetch: ${h}`);
      m.permissions.push("net.fetch.approved");
    };
    expect(errors(five)).toEqual([]);
    fails((m) => {
      five(m);
      m.permissions.push("net.fetch: e.example");
    }, /at most 5 outbound/);
    fails((m) => m.permissions.push("net.fetch.approved: a.example"), /takes no parameter/);
  });
});

test("like is text, and its last character escapes nothing", () => {
  const where = (like: unknown) =>
    storageInputs["storage.select"].safeParse({ table: "t", where: { name: { like } } }).success;
  for (const pattern of ["%ann%", "a_n", "100\\%", "\\\\", ""]) expect(where(pattern)).toBe(true);
  for (const pattern of [1, null, true, "ann\\"]) expect(where(pattern)).toBe(false);
});

describe("compareSemver", () => {
  test("follows semver precedence, prereleases included", () => {
    const order = [
      "0.9.0-canary.7",
      "0.9.0-canary.10",
      "0.9.0-rc",
      "0.9.0",
      "0.9.1",
      "0.10.0",
      "1.0.0",
    ];
    for (let i = 1; i < order.length; i++)
      expect(compareSemver(order[i - 1] as string, order[i] as string)).toBeLessThan(0);
    expect(compareSemver("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(compareSemver("1.0.0-1", "1.0.0-a")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "2.0.0")).toBe(0);
  });
});
