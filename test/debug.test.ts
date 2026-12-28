import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject, packProject } from "../src/cli/commands.js";
import {
  dbSchemaSchema,
  EXTENSION_ACTIONS,
  EXTENSION_ONLY_PERMISSIONS,
  hostInputs,
  type Manifest,
  manifestSchema,
  PARAMETRIZED_PERMISSIONS,
  parseManifest,
  STORAGE_CALLS,
  storageInputs,
  writeInputs,
} from "../src/manifest/index.js";
import { checkPackage } from "../src/package/index.js";
import { ERROR_CODES } from "../src/ui/protocol.js";
import { buildVariant, refusalRules, variants } from "./debug-variants.js";

const source = new URL("../examples/debug/", import.meta.url).pathname;
const manifest: Manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
const dbSchema = JSON.parse(readFileSync(join(source, "db/schema.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "deplo-debug-"));
let files: Map<string, Uint8Array>;
let depx: Uint8Array;

// Deplo's lib/extensions/catalog.ts gives these reach "instance"; the SDK has no reach to read.
const INSTANCE_ONLY = ["servers.manage"];
// Each needs a backup destination, which an extension never creates: the suite skips them.
const NO_DESTINATION = [
  "backups.schedule.write",
  "backups.run",
  "backups.restore",
  "backups.delete",
];
// The languages of Deplo's lib/i18n/messages.
const LANGUAGES = ["de", "en", "es", "fr", "it", "pt-BR"];

beforeAll(async () => {
  const root = join(work, "debug");
  cpSync(source, root, { recursive: true });
  // The page imports @deplocloud/sdk/ui: point it at this repo's source, no build needed.
  const sdk = join(root, "node_modules/@deplocloud/sdk");
  mkdirSync(sdk, { recursive: true });
  symlinkSync(new URL("../src", import.meta.url).pathname, join(sdk, "src"));
  writeFileSync(
    join(sdk, "package.json"),
    '{"type":"module","exports":{"./ui":"./src/ui/index.ts"}}',
  );
  await buildProject(root);
  const { path, result } = packProject(root);
  if (!result.ok) throw new Error(`the debug package fails ${result.check}: ${result.message}`);
  files = new Map(result.contents);
  depx = new Uint8Array(readFileSync(path));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

type Call = { action: string; input: Record<string, unknown> };
const inputs: Record<string, { safeParse(v: unknown): { success: boolean } }> = {
  ...hostInputs,
  ...storageInputs,
  ...writeInputs,
};
const READS = new Set([
  ...["apps.list", "apps.read", "apps.env.read", "domains.read", "team.read"],
  ...["members.read", "servers.read", "databases.list", "databases.read", "backups.read"],
  ...["logs.read", "metrics.read", "activity.read", "settings.read"],
]);

/** A fake __deplo: creations answer "own-N", reads answer someone else's resources. */
function fakeDeplo(refuse = (_: string) => false, status = "running") {
  const calls: Call[] = [];
  const storage = new Map<string, unknown>();
  let registry = "";
  let n = 0;
  globalThis.__deplo = {
    async call(action, sent) {
      // It crosses the VM as JSON.
      const input = JSON.parse(JSON.stringify(sent));
      const i = input as Record<string, unknown>;
      calls.push({ action, input: i });
      // What the SDK's own schema refuses, Deplo answers BAD_INPUT.
      if (inputs[action]?.safeParse(input).success === false)
        throw Object.assign(new Error(`${action} does not match`), { code: "BAD_INPUT" });
      if (action === "storage.write") return void storage.set(i.key as string, i.value);
      if (action === "storage.read") return structuredClone(storage.get(i.key as string) ?? null);
      if (refuse(action)) throw Object.assign(new Error("refused"), { code: "FORBIDDEN" });
      if (action === "apps.read") return { id: i.appId, status };
      if (action === "settings.read") return i.name === "greeting" ? null : "https://hooks.test/x";
      if (i.op === "list") return [{ id: "own-reg", name: registry }];
      if (action === "registries.manage" && i.op === "add") registry = i.name as string;
      if (action === "monitoring.manage") return { saveMetrics: false };
      if (READS.has(action)) return [{ id: "foreign-1", name: "not-ours" }];
      const own = `own-${++n}`;
      return { id: own, deploymentId: own, runId: own };
    },
  };
  return { calls, storage };
}

const worker = () => import("../examples/debug/src/worker.js");

/** The whole suite, as the page runs it: one call a stage until the report is finished. */
async function runSuite() {
  const run = (await worker()).functions["debug.run"];
  let report = await run({ fresh: true });
  for (let i = 0; !report.finishedAt && i < 30; i++) report = await run({ fresh: false });
  return report;
}

describe("the debug extension", () => {
  test("builds and packs into a package that passes every check", () => {
    expect(checkPackage(depx, { deploVersion: "0.9.1" })).toMatchObject({ ok: true });
    expect([...files.keys()].filter((k) => k.startsWith("locales/")).sort()).toEqual(
      LANGUAGES.map((l) => `locales/${l}.json`),
    );
  });

  test("its locales translate the manifest and the page, and nothing else", () => {
    const page = readFileSync(join(source, "src/ui.ts"), "utf8");
    const keys = new Set([
      "name",
      "description",
      ...(manifest.user_permissions ?? []).map((u) => `permissions.${u.name}`),
      ...(manifest.ui?.pages ?? []).map((p) => `pages.${p.path}.title`),
      ...Object.keys(manifest.settings ?? {}).map((s) => `settings.${s}.label`),
      ...(manifest.webhooks ?? []).map((w) => `webhooks.${w.id}.label`),
      ...Object.entries(manifest.slots ?? {}).flatMap(([slot, s]) => [
        `slots.${slot}.title`,
        ...(s.actions ?? []).map((a) => `slots.${slot}.${"page" in a ? a.page : a.function}`),
      ]),
      ...[...page.matchAll(/t\("(ui\.[^"]+)"/g)].map((m) => m[1] as string),
      ...[...page.matchAll(/"(ui\.(?:running|loading|failed|runFailed))"/g)].map(
        (m) => m[1] as string,
      ),
      ...["action", "result", "detail"].map((c) => `ui.column.${c}`),
      ...["ok", "skipped", "unavailable", "error"].map((r) => `ui.result.${r}`),
      ...["ui", "cron"].map((tr) => `ui.trigger.${tr}`),
      ...ERROR_CODES.map((c) => `ui.errors.${c}`),
    ]);
    for (const lang of readdirSync(join(source, "locales"))) {
      const locale = JSON.parse(readFileSync(join(source, "locales", lang), "utf8"));
      expect(Object.keys(locale).sort()).toEqual([...keys].sort());
    }
  });

  test("its db/schema.json is in the package and uses every column type", () => {
    expect(files.has("db/schema.json")).toBe(true);
    expect(unused(dbSchemaSchema, [dbSchema], "")).toEqual([]);
  });

  test("its handlers match what the manifest declares", async () => {
    const w = await worker();
    expect(Object.keys(w.functions).sort()).toEqual(Object.keys(manifest.actions ?? {}).sort());
    expect(Object.keys(w.schedules)).toEqual((manifest.schedules ?? []).map((s) => s.id));
    const events = manifest.permissions.filter((p) => p.startsWith("events.subscribe: "));
    expect(Object.keys(w.webhooks)).toEqual((manifest.webhooks ?? []).map((h) => h.id));
    expect(Object.keys(w.events)).toEqual(events.map((p) => p.slice("events.subscribe: ".length)));
  });

  test("an event and a webhook are added to the report", async () => {
    const { storage } = fakeDeplo();
    const w = await worker();
    await runSuite();
    const at = "2026-01-01T00:00:00.000Z";
    const ids = { teamId: "team_1", appId: "prj_1", serverId: null };
    await w.events["deployment.succeeded"]({ event: "deployment.succeeded", at, ...ids });
    await w.webhooks.incoming({ method: "POST", headers: {}, query: {}, body: "hello" });
    const { checks } = storage.get("report") as { checks: { value?: string }[] };
    expect(checks.slice(-2).map((c) => c.value)).toEqual([
      `deployment.succeeded of prj_1 at ${at}`,
      "POST, 5 characters",
    ]);
  });

  test("the schedule runs one suite a day, a stage a minute", async () => {
    const { storage } = fakeDeplo();
    const { suite } = (await worker()).schedules;
    let report = await suite();
    for (let i = 0; report && !report.finishedAt && i < 30; i++) report = await suite();
    expect(report?.finishedAt).toBeString();
    expect(await suite()).toBeUndefined();
    const now = new Date().toISOString();
    storage.set("report", { trigger: "ui", startedAt: now, finishedAt: null, checks: [] });
    expect(await suite()).toBeUndefined();
  });

  test("the suite writes only to what it created, and debug.report returns it", async () => {
    const { calls } = fakeDeplo();
    const w = await worker();
    const report = await runSuite();
    const skipped = report.checks.filter((c) => c.state !== "ok");
    expect(skipped.map((c) => [c.action, c.state])).toEqual(
      NO_DESTINATION.map((a) => [a, "skipped"]),
    );
    expect(skipped[0]?.error).toMatch(/backup destination/);
    for (const { action, input } of calls) {
      if (READS.has(action)) continue;
      for (const [k, v] of Object.entries(input)) {
        if (k === "id" || k.endsWith("Id")) expect(`${action} ${k}=${v}`).toMatch(/=own-\w+$/);
        if (k === "name") expect(`${action} ${v}`).toMatch(/ debug-/);
      }
    }
    expect(await w.functions["debug.report"]()).toEqual(report);
  });

  test("a report that cannot be saved ends the suite, with the failure in it", async () => {
    globalThis.__deplo = {
      async call(action, input) {
        if (action === "storage.write" && (input as { key: string }).key === "report")
          throw Object.assign(new Error("quota"), { code: "UNAVAILABLE" });
        return action === "storage.read" ? null : { id: "own-1" };
      },
    };
    const report = await runSuite();
    expect(report.checks.at(-1)).toEqual({
      action: "storage.write",
      state: "error",
      error: "saving the report: UNAVAILABLE: quota",
    });
  });

  test("a refused creation skips what depends on it, and nothing is sent without an id", async () => {
    const { calls } = fakeDeplo((a) => a === "apps.create");
    const report = await runSuite();
    const restart = report.checks.find((c) => c.action === "apps.restart");
    expect(restart).toMatchObject({ state: "skipped" });
    expect(report.checks.find((c) => c.action === "apps.create")).toMatchObject({
      state: "error",
      error: "FORBIDDEN: refused",
    });
    for (const { input } of calls) expect(Object.values(input)).not.toContain(undefined);
  });

  test("no stage goes past Deplo's 100 calls, even waiting for a deploy that never runs", async () => {
    const { calls } = fakeDeplo(() => false, "deploying");
    const run = (await worker()).functions["debug.run"];
    let report = await run({ fresh: true });
    for (let i = 0; !report.finishedAt && i < 30; i++) {
      calls.length = 0;
      report = await run({ fresh: false });
      expect(calls.length).toBeLessThanOrEqual(100);
    }
    const wait = report.checks.filter((c) => c.action === "apps.read").at(-1);
    expect(wait).toEqual({
      action: "apps.read",
      state: "error",
      error: "still deploying after the deploy",
    });
  });

  /** fakeDeplo with some answers replaced by an error. */
  const failing = (
    error: (action: string, op?: string) => [code: string, message: string] | null,
  ) => {
    fakeDeplo();
    const real = globalThis.__deplo.call;
    globalThis.__deplo.call = async (action, input) => {
      const e = error(action, (input as { op?: string }).op);
      if (e) throw Object.assign(new Error(e[1]), { code: e[0] });
      return real(action, input);
    };
  };

  test("a refusal Deplo gives by design is the expected result", async () => {
    failing((action, op) => {
      if (action === "apps.rollback") return ["BAD_INPUT", "nothing to roll back to"];
      if (action === "apps.console") return ["BAD_INPUT", "The console is turned off."];
      if (action === "apps.crons.manage" && op === "cancel") return ["BAD_INPUT", "already over"];
      return null;
    });
    const refused = (await runSuite()).checks.filter((c) => c.value?.startsWith("expected"));
    expect(refused.map((c) => [c.action, c.state, c.value])).toEqual([
      ["apps.console", "ok", "expected refusal: BAD_INPUT: The console is turned off."],
      ["apps.crons.manage", "ok", "expected refusal: BAD_INPUT: already over"],
      ["apps.rollback", "ok", "expected refusal: BAD_INPUT: nothing to roll back to"],
    ]);
  });

  test("the metrics switch is written back as it was found", async () => {
    const { calls } = fakeDeplo();
    await runSuite();
    expect(calls.filter((c) => c.action === "monitoring.manage").map((c) => c.input)).toEqual([
      { op: "read" },
      { op: "switch", enabled: false },
    ]);
  });

  test("an action Deplo does not run yet is unavailable, not an error", async () => {
    failing((a) => (a === "monitoring.manage" ? ["UNAVAILABLE", "not supported yet"] : null));
    const check = (await runSuite()).checks.find((c) => c.action === "monitoring.manage");
    expect(check?.state).toBe("unavailable");
  });

  test("a run first deletes what an interrupted one recorded, and reports it", async () => {
    const { calls, storage } = fakeDeplo();
    const run = (await worker()).functions["debug.run"];
    await run({ fresh: true });
    await run({ fresh: false });
    const recorded = storage.get("leftovers") as Call[];
    const deletes = [
      "databases.delete",
      "folders.delete",
      "projects.delete",
      "environments.manage",
      "apps.delete",
    ];
    expect(recorded.map((l) => l.action)).toEqual(deletes);

    calls.length = 0;
    const report = await run({ fresh: true });
    const undone = calls.filter((c) => !c.action.startsWith("storage.")).slice(0, 5);
    expect(undone.map((c) => c.input)).toEqual([...recorded].reverse().map((l) => l.input));
    expect(report.checks.slice(0, 5).map((c) => c.action)).toEqual([...deletes].reverse());
    expect(report.checks[0]?.value).toMatch(/^leftover debug-\w+-app deleted$/);
    expect(storage.get("leftovers")).toEqual([]);
  });
});

// These fail as soon as the SDK grows and the debug extension lags behind.
describe("the debug extension keeps up with the SDK", () => {
  test("every catalog action is declared and called by the worker", async () => {
    const { calls } = fakeDeplo();
    await runSuite();
    const called = new Set(calls.map((c) => c.action));
    const actions = EXTENSION_ACTIONS.filter(
      (a) => !INSTANCE_ONLY.includes(a) && !NO_DESTINATION.includes(a),
    );
    const runtime = [...Object.keys(STORAGE_CALLS), ...Object.keys(hostInputs)];
    expect(actions.filter((a) => !manifest.permissions.includes(a))).toEqual([]);
    expect([...actions, ...runtime].filter((a) => !called.has(a))).toEqual([]);
  });

  test("every extension-only and parametrized permission is declared, but for the profile's", () => {
    const declared = new Set(manifest.permissions.map((p) => p.split(": ")[0]));
    const kinds = [...EXTENSION_ONLY_PERMISSIONS, ...PARAMETRIZED_PERMISSIONS];
    expect(kinds.filter((k) => !declared.has(k))).toEqual(["net.fetch.approved"]);
  });

  test("every schema field and enum value is used, but for 0.14.0's and provides", () => {
    // The Deplo in use still reads the 0.13.0 schema: a newer field would make it refuse the package.
    expect(unused(manifestSchema, [manifest], "")).toEqual([
      ".profile",
      ".webhooks[].sync",
      ".webhooks[].public",
      ".ui.pages[].area",
      ".ui.pages[].icon",
      ".provides",
    ]);
    expect(variants.some((v) => v.name === "provides")).toBe(true);
  });

  test("every refusal rule of schema.ts and check.ts has a broken variant", () => {
    const results = variants.map((v) => {
      const { zip, options } = buildVariant(files, v);
      return checkPackage(zip, options);
    });
    const rules = refusalRules();
    expect(rules.length).toBeGreaterThan(40);
    const missed = rules.filter(
      (rule) =>
        !results.some((r) => !r.ok && r.check === rule.check && rule.pattern.test(r.message)),
    );
    expect(missed.map((r) => `${r.check}: ${r.text}`)).toEqual([]);
  });
});

describe("broken variants are refused for the right reason", () => {
  for (const v of variants)
    test(v.name, () => {
      const { zip, options } = buildVariant(files, v);
      const r = checkPackage(zip, options);
      expect(r.ok ? "accepted" : r.check).toBe(v.check);
      if (!r.ok) expect(r.message).toMatch(v.reason);
    });

  // ADR-0053 amendment 1: an instance action without `profile` does not validate. The SDK has
  // no such rule yet; when it gets one this passes, and .failing turns that into a failure.
  for (const action of INSTANCE_ONLY)
    test.failing(`instance-only ${action} without a profile`, () => {
      const m = { ...manifest, permissions: [...manifest.permissions, action] };
      expect(parseManifest(m).ok).toBe(false);
    });
});

/** The schema paths and enum values a set of manifest values never uses. */
function unused(schema: unknown, values: unknown[], path: string): string[] {
  const def = (schema as { _zod: { def: Record<string, unknown> } })._zod.def;
  const present = values.filter((v) => v !== undefined && v !== null);
  switch (def.type) {
    case "optional":
    case "nullable":
      return present.length ? unused(def.innerType, present, path) : [];
    case "array":
      return unused(def.element, present.flat(), `${path}[]`);
    case "record":
      return unused(def.valueType, present.flatMap(Object.values), `${path}{}`);
    case "enum":
      return Object.values(def.entries as object)
        .filter((o) => !present.includes(o))
        .map((o) => `${path}=${o}`);
    case "object":
      return Object.entries(def.shape as object).flatMap(([k, s]) => {
        const vs = present.map((v) => (v as Record<string, unknown>)[k]);
        return vs.some((v) => v !== undefined) ? unused(s, vs, `${path}.${k}`) : [`${path}.${k}`];
      });
    default:
      return [];
  }
}
