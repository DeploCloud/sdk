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
  type Manifest,
  manifestSchema,
  PARAMETRIZED_PERMISSIONS,
  parseManifest,
  STORAGE_CALLS,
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
const READS = new Set([
  ...["apps.list", "apps.read", "apps.env.read", "secrets.reveal", "domains.read", "team.read"],
  ...["members.read", "servers.read", "databases.list", "databases.read", "backups.read"],
  ...["logs.read", "metrics.read", "activity.read", "settings.read"],
]);

/** A fake __deplo: creations answer "own-N", reads answer someone else's resources. */
function fakeDeplo(refuse = (_: string) => false) {
  const calls: Call[] = [];
  const storage = new Map<string, unknown>();
  let n = 0;
  globalThis.__deplo = {
    async call(action, input) {
      const i = input as Record<string, unknown>;
      calls.push({ action, input: i });
      if (action === "storage.write") return void storage.set(i.key as string, i.value);
      if (action === "storage.read") return storage.get(i.key as string) ?? null;
      if (refuse(action)) throw Object.assign(new Error("refused"), { code: "FORBIDDEN" });
      if (READS.has(action)) return [{ id: "foreign-1", name: "not-ours" }];
      return { id: `own-${++n}` };
    },
  };
  return { calls, storage };
}

const worker = () => import("../examples/debug/src/worker.js");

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
      ...[...page.matchAll(/t\("(ui\.[^"]+)"/g)].map((m) => m[1] as string),
      ...[...page.matchAll(/"(ui\.(?:running|loading|failed|runFailed))"/g)].map(
        (m) => m[1] as string,
      ),
      ...["action", "result", "detail"].map((c) => `ui.column.${c}`),
      ...["ok", "error"].map((r) => `ui.result.${r}`),
      ...["ui", "cron", "event"].map((tr) => `ui.trigger.${tr}`),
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

  test("its handlers match the functions, schedules and events of the manifest", async () => {
    const w = await worker();
    expect(Object.keys(w.functions).sort()).toEqual(Object.keys(manifest.actions ?? {}).sort());
    expect(Object.keys(w.schedules)).toEqual((manifest.schedules ?? []).map((s) => s.id));
    const events = manifest.permissions.filter((p) => p.startsWith("events.subscribe: "));
    expect(Object.keys(w.events)).toEqual(events.map((p) => p.slice("events.subscribe: ".length)));
  });

  test("an event runs the suite at most once an hour", async () => {
    fakeDeplo();
    const w = await worker();
    expect((await w.events["deployment.succeeded"]())?.trigger).toBe("event");
    expect(await w.events["deployment.succeeded"]()).toBeUndefined();
  });

  test("the suite writes only to what it created, and debug.report returns it", async () => {
    const { calls } = fakeDeplo();
    const w = await worker();
    const report = await w.functions["debug.run"]();
    expect(report.checks.every((c) => c.ok)).toBe(true);
    for (const { action, input } of calls) {
      if (READS.has(action)) continue;
      for (const [k, v] of Object.entries(input)) {
        if (k.endsWith("Id")) expect(`${action} ${k}=${v}`).toMatch(/=own-\d+$/);
        if (k === "name") expect(`${action} ${v}`).toMatch(/ debug-/);
      }
    }
    expect(await w.functions["debug.report"]()).toEqual(report);
  });

  test("a report that cannot be saved is still returned, with the failure in it", async () => {
    globalThis.__deplo = {
      async call(action, input) {
        if (action === "storage.write" && (input as { key: string }).key === "report")
          throw Object.assign(new Error("quota"), { code: "UNAVAILABLE" });
        return action === "storage.read" ? null : { id: "own-1" };
      },
    };
    const report = await (await worker()).functions["debug.run"]();
    expect(report.checks.at(-1)).toEqual({
      action: "storage.write",
      ok: false,
      error: "saving the report: UNAVAILABLE: quota",
    });
  });

  test("a refused creation skips what depends on it, and nothing is sent without an id", async () => {
    const { calls } = fakeDeplo((a) => a === "apps.create");
    const report = await (await worker()).schedules.suite();
    const restart = report.checks.find((c) => c.action === "apps.restart");
    expect(restart).toMatchObject({ ok: false, error: expect.stringMatching(/skipped/) });
    expect(report.checks.find((c) => c.action === "apps.create")?.error).toBe("FORBIDDEN: refused");
    for (const { input } of calls) expect(Object.values(input)).not.toContain(undefined);
  });
});

// These fail as soon as the SDK grows and the debug extension lags behind.
describe("the debug extension keeps up with the SDK", () => {
  test("every catalog action is declared and called by the worker", async () => {
    const { calls } = fakeDeplo();
    await (await worker()).functions["debug.run"]();
    const called = new Set(calls.map((c) => c.action));
    const actions = EXTENSION_ACTIONS.filter((a) => !INSTANCE_ONLY.includes(a));
    const runtime = [
      ...Object.keys(STORAGE_CALLS),
      "ui.toast",
      "net.fetch",
      "net.fetch.configurable",
    ];
    expect(actions.filter((a) => !manifest.permissions.includes(a))).toEqual([]);
    expect([...actions, ...runtime].filter((a) => !called.has(a))).toEqual([]);
  });

  test("every extension-only and parametrized permission is declared", () => {
    const declared = new Set(manifest.permissions.map((p) => p.split(": ")[0]));
    const kinds = [...EXTENSION_ONLY_PERMISSIONS, ...PARAMETRIZED_PERMISSIONS];
    expect(kinds.filter((k) => !declared.has(k))).toEqual([]);
  });

  test("every schema field and enum value is used, provides only in a broken variant", () => {
    expect(unused(manifestSchema, [manifest], "")).toEqual([".provides"]);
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
