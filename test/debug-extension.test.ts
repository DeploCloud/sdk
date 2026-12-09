import { beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BuildResult, buildProject } from "../src/package/build.js";
import { ACTIONS } from "../src/v1/catalog.js";

// examples/debug built and run against a fake host; needs `bun run build` first.
const ROOT = resolve("examples/debug");
let built: BuildResult;

const app = (id: string, status = "running") => ({
  id,
  slug: id,
  name: id.toUpperCase(),
  status,
  url: null,
  projectId: "p1",
  updatedAt: "2026-12-07T10:00:00.000Z",
});

// Answers like Deplo would: FORBIDDEN outside the manifest, v1 shapes for the typed actions.
function fakeHost(over: Record<string, unknown> = {}) {
  const allowed = new Set(built.manifest.permissions);
  const calls: string[] = [];
  const answers: Record<string, unknown> = {
    "apps.list": [app("a1"), app("a2", "busy")],
    "apps.read": { ...app("a1"), latestDeployment: null },
    "apps.restart": { accepted: true },
    "logs.read": { container: "web", lines: ["up"], truncated: false },
    ...over,
  };
  return {
    calls,
    call: async (action: string) => {
      calls.push(action);
      if (!allowed.has(action)) throw { code: "FORBIDDEN", message: `${action} not in manifest` };
      return answers[action] ?? {};
    },
  };
}

type Worker = {
  apiVersion: string;
  onSchedule: Record<string, (ctx: unknown) => Promise<{ results: Result[] }>>;
  onEvent: Record<string, (ctx: unknown) => unknown>;
  functions: Record<string, (ctx: unknown) => Promise<{ ctx: unknown; result: Result }>>;
};
type Result = { action: string; ok: boolean; code?: string; problems?: string[] };

let n = 0;
async function loadWorker(host: ReturnType<typeof fakeHost>): Promise<Worker> {
  (globalThis as { __deplo?: unknown }).__deplo = host;
  const file = join(mkdtempSync(join(tmpdir(), "debug-worker-")), `w${n++}.mjs`);
  writeFileSync(file, built.files.get("worker/index.mjs") as Uint8Array);
  return (await import(file)).default;
}

beforeAll(async () => {
  const link = join(ROOT, "node_modules/@deplocloud/sdk");
  if (!existsSync(link)) {
    mkdirSync(join(ROOT, "node_modules/@deplocloud"), { recursive: true });
    symlinkSync(resolve("."), link);
  }
  built = await buildProject(ROOT);
}, 30_000);

test("the debug extension passes every install check and type-checks", () => {
  expect([...built.files.keys()].sort()).toEqual([
    "checksums.sha256",
    "dist/index.mjs",
    "dist/style.css",
    "manifest.json",
    "static/icon.svg",
    "worker/index.mjs",
  ]);
  expect(new TextDecoder().decode(built.files.get("worker/index.mjs"))).not.toContain("import ");
  execFileSync(resolve("node_modules/.bin/tsc"), ["-p", ROOT], { encoding: "utf8" });
}, 30_000);

test("the manifest asks for every action but the one the Judge must deny", () => {
  const asked = new Set(built.manifest.permissions);
  expect(ACTIONS.filter((a) => !asked.has(a))).toEqual(["servers.manage"]);
});

test("the schedule probes every read and gets FORBIDDEN outside the manifest", async () => {
  const host = fakeHost();
  const w = await loadWorker(host);
  expect(w.apiVersion).toBe("v1");
  const { results } = await (w.onSchedule.tick as Worker["onSchedule"][string])({});
  expect(results.filter((r) => !r.ok)).toEqual([]);
  expect(results.at(-1)).toMatchObject({ action: "servers.manage", code: "FORBIDDEN", ok: true });
  for (const r of results) expect(ACTIONS as readonly string[]).toContain(r.action);
  expect(host.calls).toHaveLength(15);
});

test("a v1 contract break from Deplo shows up as a failed probe", async () => {
  const w = await loadWorker(fakeHost({ "apps.list": [app("a1", "active")], "logs.read": {} }));
  const { results } = await (w.onSchedule.tick as Worker["onSchedule"][string])({});
  const failed = Object.fromEntries(
    results.filter((r) => !r.ok).map((r) => [r.action, r.problems]),
  );
  expect(failed["apps.list"]).toEqual(['[0].status "active" is not v1']);
  expect(failed["logs.read"]).toHaveLength(3);
});

test("functions echo their context and call through the bridge", async () => {
  const host = fakeHost();
  const w = await loadWorker(host);
  const ctx = { input: { appId: "a1" }, user: { id: "u1", name: "Ada" }, teamId: "t1" };
  const r = await (w.functions["debug.restart_app"] as Worker["functions"][string])(ctx);
  expect(r).toMatchObject({ ctx, result: { action: "apps.restart", ok: true } });
  const call = await (w.functions["debug.call"] as Worker["functions"][string])({
    ...ctx,
    input: { action: "servers.manage", input: {} },
  });
  expect(call.result.code).toBe("FORBIDDEN");
  expect(
    await (w.onEvent["deployment.succeeded"] as Worker["onEvent"][string])({ event: "x" }),
  ).toEqual({
    ctx: { event: "x" },
  });
});
