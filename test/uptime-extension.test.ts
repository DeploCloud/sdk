import { beforeAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseDbSchema } from "../src/manifest/db.js";
import { parseManifest } from "../src/manifest/schema.js";
import { type BuildResult, buildProject } from "../src/package/build.js";
import { createTestHost } from "../src/testing/index.js";
import type { WorkerDefinition } from "../src/worker/index.js";

// examples/uptime built, then driven through the real Extension Host; needs `bun run build` first.
const ROOT = resolve("examples/uptime");
const HOOK = "https://alerts.acme.com/hook";
const SITE = "https://web.acme.com";
let built: BuildResult;
let worker: WorkerDefinition;

beforeAll(async () => {
  const link = join(ROOT, "node_modules/@deplocloud/sdk");
  if (!existsSync(link)) {
    mkdirSync(join(ROOT, "node_modules/@deplocloud"), { recursive: true });
    symlinkSync(resolve("."), link);
  }
  built = await buildProject(ROOT);
  const file = join(mkdtempSync(join(tmpdir(), "uptime-worker-")), "w.mjs");
  writeFileSync(file, built.files.get("worker/index.mjs") as Uint8Array);
  worker = (await import(file)).default;
}, 30_000);

const viewer = { user: { id: "usr_v", name: "Vera" }, teamId: "team_a" };
const member = { user: { id: "usr_m", name: "Mario" }, teamId: "team_a" };

function setup(answers: number[] = []) {
  const read = (f: string) => JSON.parse(readFileSync(join(ROOT, f), "utf8"));
  const site = [...answers];
  const t = createTestHost({
    manifest: parseManifest(read("manifest.json")),
    db: parseDbSchema(read("db/schema.json")),
    settings: { alertWebhook: HOOK },
    messages: { en: read("locales/en.json").messages },
    // A viewer holds the team's view permission and nothing else.
    can: (u, p) => u !== "usr_v" || p === "ext.uptime.view",
    actions: {
      "apps.list": () => [
        {
          id: "prj_1",
          slug: "web",
          name: "Web",
          status: "running",
          url: SITE,
          projectId: null,
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
        {
          id: "prj_2",
          slug: "worker",
          name: "Worker",
          status: "running",
          url: null,
          projectId: null,
          updatedAt: "2026-12-10T00:00:00.000Z",
        },
      ],
      "apps.restart": () => ({ accepted: true }),
    },
    fetch: (req) => ({
      status: req.url === HOOK ? 204 : (site.shift() ?? 200),
      headers: {},
      body: "",
    }),
  });
  t.approve("checks", SITE);
  return t;
}

const add = (t: ReturnType<typeof setup>) =>
  t.run(worker, "uptime.add", { appId: "prj_1", name: "Web", url: SITE }, member);

test("the pilot passes every install check", () => {
  expect([...built.files.keys()].sort()).toEqual([
    "checksums.sha256",
    "db/schema.json",
    "dist/index.mjs",
    "dist/style.css",
    "locales/en.json",
    "locales/it.json",
    "manifest.json",
    "static/icon.svg",
    "worker/index.mjs",
  ]);
});

test("a member adds a check, the apps without one are offered", async () => {
  const t = setup();
  const apps = await t.run(worker, "uptime.apps", {}, member);
  expect(apps).toEqual([{ id: "prj_1", name: "Web", url: SITE }]);
  expect(await add(t)).toMatchObject({ status: "up", fails: 0, last_code: 200 });
  expect(await t.run(worker, "uptime.apps", {}, member)).toEqual([]);
  const list = await t.run<{ checks: { uptime: number }[] }>(worker, "uptime.list", {}, viewer);
  expect(list.checks[0]?.uptime).toBe(100);
});

test("an address nobody approved is refused before a request leaves", async () => {
  const t = setup();
  const other = { appId: "prj_1", name: "Web", url: "https://other.acme.com" };
  const r = await t.run<{ status: string; last_code: number | null }>(
    worker,
    "uptime.add",
    other,
    member,
  );
  expect(r).toMatchObject({ status: "pending", last_code: null });
  expect(t.fetches.map((f) => f.url)).not.toContain("https://other.acme.com");
});

test("three misses make it down once, with one alert each way", async () => {
  const t = setup([200, 503, 503, 503, 503, 200]);
  await add(t);
  for (let i = 0; i < 5; i++) await t.schedule(worker, "check");
  const [check] = t.tables.get("checks") ?? [];
  expect(check).toMatchObject({ status: "up", fails: 0 });
  const alerts = t.fetches
    .filter((f) => f.url === HOOK)
    .map((f) => JSON.parse(f.body ?? "{}").text);
  expect(alerts).toEqual([`Web stopped answering at ${SITE} (HTTP 503).`, "Web answers again."]);
  const incidents = t.tables.get("incidents") ?? [];
  expect(incidents.map((i) => i.detail).sort()).toEqual(["HTTP 503", "answers again"]);
});

test("Deplo's own app.down and app.up land in the incidents", async () => {
  const t = setup();
  await t.emit(worker, "app.down", {
    teamId: "team_a",
    appId: "prj_1",
    appName: "Web",
    since: "2026-12-10T08:00:00.000Z",
  });
  await t.emit(worker, "app.up", {
    teamId: "team_a",
    appId: "prj_1",
    appName: "Web",
    downForMs: 42_000,
  });
  const rows = t.tables.get("incidents") ?? [];
  expect(rows.map((r) => [r.source, r.detail])).toEqual([
    ["deplo", "Deplo saw the app stop"],
    ["deplo", "back after 42 s"],
  ]);
});

test("the slots show the badge to all, the button only to who may press it", async () => {
  const t = setup();
  const place = { teamId: "team_a", appId: "prj_1" };
  expect(await t.slot(worker, "app.actions", place, member)).toEqual([]);
  await add(t);
  const [badge] = await t.slot(worker, "app.sidebar", place, viewer);
  expect(badge?.content).toMatchObject({
    kind: "badges",
    items: [{ label: "Last 24 h", value: "100%", tone: "good" }],
  });
  const [actions] = await t.slot(worker, "app.actions", place, member);
  expect(actions?.content).toMatchObject({
    items: [{ function: "uptime.check_now", label: "Check now" }],
  });
  expect(await t.slot(worker, "app.actions", place, viewer)).toEqual([]);
});

test("a viewer reads the checks but changes nothing", async () => {
  const t = setup();
  await add(t);
  expect(await t.run(worker, "uptime.list", {}, viewer)).toMatchObject({
    checks: [{ app_id: "prj_1" }],
  });
  for (const fn of ["uptime.add", "uptime.check_now", "uptime.restart"])
    await expect(t.run(worker, fn, { appId: "prj_1" }, viewer)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  expect(await t.run(worker, "uptime.restart", { appId: "prj_1" }, member)).toEqual({
    accepted: true,
  });
});

test("removing a check drops its history", async () => {
  const t = setup();
  const c = (await add(t)) as { id: string };
  expect(await t.run(worker, "uptime.remove", { id: c.id }, member)).toEqual({ removed: true });
  expect(t.tables.get("checks")).toEqual([]);
  expect(t.tables.get("results")).toEqual([]);
});
