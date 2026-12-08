import { expect, test } from "bun:test";
import { manifestSchema, schemaName } from "../src/manifest/schema.js";
import { NEVER_GRANTED } from "../src/v1/catalog.js";
import { uptime } from "./fixtures.js";

const errors = (m: unknown) => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

test("the Uptime manifest from the design is valid", () => {
  expect(errors(uptime())).toEqual([]);
});

test("rejects provides and any unknown field", () => {
  expect(errors({ ...uptime(), provides: [] }).length).toBeGreaterThan(0);
  expect(errors({ ...uptime(), extra: 1 }).length).toBeGreaterThan(0);
});

test("rejects a bad slug and the v8 runtime", () => {
  expect(errors({ ...uptime(), slug: "Up" }).length).toBeGreaterThan(0);
  const m = uptime();
  expect(errors({ ...m, worker: { ...m.worker, runtime: "v8" } }).length).toBeGreaterThan(0);
});

test("rejects crons with seconds and schedules without the cron permission", () => {
  expect(
    errors({ ...uptime(), schedules: [{ id: "x", cron: "* * * * * *" }] }).length,
  ).toBeGreaterThan(0);
  const m = uptime();
  expect(errors({ ...m, permissions: m.permissions.filter((p) => p !== "cron") })).toContain(
    'schedules need the "cron" permission',
  );
});

test("rejects unknown permissions and foreign function permissions", () => {
  expect(errors({ ...uptime(), permissions: ["apps.everything"] })).toContain(
    'unknown permission "apps.everything"',
  );
  expect(errors({ ...uptime(), actions: { "uptime.x": "manage_everything" } }).length).toBe(1);
  const m = uptime();
  const foreign = { ...m.user_permissions?.[0], name: "ext.other.add_check" };
  expect(errors({ ...m, user_permissions: [foreign] }).length).toBeGreaterThan(0);
});

test("caps outbound destinations at five", () => {
  const hosts = ["a", "b", "c", "d", "e", "f"].map((h) => `net.fetch: ${h}.example.com`);
  expect(errors({ ...uptime(), permissions: hosts })).toContain("at most 5 outbound destinations");
});

test("a configurable destination needs a url setting", () => {
  const m = uptime();
  expect(
    errors({ ...m, permissions: [...m.permissions, "net.fetch.configurable: target"] }),
  ).toContain('net.fetch.configurable needs a url setting "target"');
});

test("derives the Postgres schema name", () => {
  expect(schemaName("uptime-monitor")).toBe("ext_uptime_monitor");
});

test("rejects a function guarded by a capability never granted to extensions", () => {
  for (const cap of NEVER_GRANTED)
    expect(errors({ ...uptime(), actions: { "uptime.x": cap } })).toEqual([
      `"${cap}" is never granted to an extension`,
    ]);
  expect(errors({ ...uptime(), actions: { "uptime.x": "manage_monitoring" } })).toEqual([]);
});
