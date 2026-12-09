import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { build as rolldown } from "rolldown";
import { type Manifest, parseManifest } from "../manifest/schema.js";
import { parsePermission } from "../v1/catalog.js";
import type { WorkerDefinition } from "../worker/index.js";
import { type CheckResult, checkPackage, checksumsFile } from "./check.js";
import { openApi } from "./openapi.js";
import { writeDepx } from "./zip.js";

// The worker runs in QuickJS, so every bundle is lowered to ES2020.
const TARGET = "es2020";

async function bundle(
  input: string,
  entry: string,
  platform: "browser" | "neutral",
): Promise<Map<string, Uint8Array>> {
  const dir = dirname(entry);
  const { output } = await rolldown({
    input,
    platform,
    write: false,
    logLevel: "silent",
    transform: {
      target: TARGET,
      jsx: "react-jsx",
      define: { "process.env.NODE_ENV": '"production"' },
    },
    output: {
      format: "esm",
      minify: true,
      entryFileNames: basename(entry),
      chunkFileNames: "[name]-[hash].mjs",
    },
  });
  const files = new Map<string, Uint8Array>();
  for (const o of output) {
    if (o.type === "chunk" && platform === "neutral" && o.imports.length)
      throw new Error(
        `${input} imports ${o.imports.join(", ")}: the worker runs without Node or npm at runtime`,
      );
    files.set(
      `${dir}/${o.fileName}`,
      o.type === "chunk" ? new TextEncoder().encode(o.code) : toBytes(o.source),
    );
  }
  return files;
}

const toBytes = (s: string | Uint8Array) =>
  typeof s === "string" ? new TextEncoder().encode(s) : s;

function copyDir(root: string, dir: string, files: Map<string, Uint8Array>): void {
  const abs = join(root, dir);
  if (!existsSync(abs)) return;
  for (const name of readdirSync(abs, { recursive: true, encoding: "utf8" })) {
    const p = join(abs, name);
    if (statSync(p).isFile()) files.set(relative(root, p).split("\\").join("/"), readFileSync(p));
  }
}

const firstOf = (root: string, names: string[]) =>
  names.map((n) => join(root, n)).find((p) => existsSync(p));

interface TailwindNode {
  compile(
    css: string,
    o: { base: string; onDependency(p: string): void },
  ): Promise<{
    root: "none" | null | { base: string; pattern: string };
    sources: { base: string; pattern: string; negated: boolean }[];
    build(candidates: string[]): string;
  }>;
  optimize(css: string, o: { minify: boolean }): { code: string };
}

// Tailwind is the extension's own dependency: used when the stylesheet imports it and it is installed.
async function styles(root: string, file: string): Promise<Uint8Array> {
  const css = readFileSync(file, "utf8");
  if (!/@import\s+["']tailwindcss/.test(css)) return new TextEncoder().encode(css);
  const req = createRequire(join(root, "package.json"));
  let node: TailwindNode;
  let oxide: { Scanner: new (o: { sources: unknown[] }) => { scan(): string[] } };
  try {
    node = await import(pathToFileURL(req.resolve("@tailwindcss/node")).href);
    oxide = await import(pathToFileURL(req.resolve("@tailwindcss/oxide")).href);
  } catch {
    throw new Error(
      `${file} imports tailwindcss: install tailwindcss, @tailwindcss/node and @tailwindcss/oxide`,
    );
  }
  const base = dirname(file);
  const compiler = await node.compile(css, { base, onDependency: () => {} });
  const sources = [
    ...(compiler.root === "none"
      ? []
      : [{ ...(compiler.root ?? { base, pattern: "**/*" }), negated: false }]),
    ...compiler.sources,
  ];
  const built = compiler.build(new oxide.Scanner({ sources }).scan());
  return new TextEncoder().encode(node.optimize(built, { minify: true }).code);
}

const same = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

// Loads the built worker and checks its handlers against the manifest, both ways.
async function checkHandlers(m: Manifest, code: Uint8Array): Promise<WorkerDefinition> {
  const file = join(mkdtempSync(join(tmpdir(), "deplo-ext-")), "worker.mjs");
  writeFileSync(file, code);
  const w = (await import(pathToFileURL(file).href)).default ?? {};
  const want: [string, string[], string[]][] = [
    ["functions", Object.keys(w.functions ?? {}), Object.keys(m.actions ?? {})],
    ["onSchedule", Object.keys(w.onSchedule ?? {}), (m.schedules ?? []).map((s) => s.id)],
    ["routes", Object.keys(w.routes ?? {}), (m.routes ?? []).map((r) => `${r.method} ${r.path}`)],
    [
      "onEvent",
      Object.keys(w.onEvent ?? {}),
      m.permissions
        .map(parsePermission)
        .filter((p) => p?.name === "events.subscribe")
        .map((p) => p?.arg as string),
    ],
    [
      "slots",
      Object.keys(w.slots ?? {}),
      m.permissions
        .map(parsePermission)
        .filter((p) => p?.name === "ui.slot")
        .map((p) => p?.arg as string),
    ],
  ];
  for (const [what, has, declared] of want)
    if (!same(has, declared))
      throw new Error(
        `worker ${what} [${has.join(", ")}] do not match the manifest [${declared.join(", ")}]`,
      );
  return w;
}

export interface BuildResult extends CheckResult {
  zip: Uint8Array;
  fileName: string;
}

// Sources by convention: src/worker.ts, src/ui.ts(x), src/style.css; static/, locales/ and db/ as they are.
export async function buildProject(root: string): Promise<BuildResult> {
  const manifestText = readFileSync(join(root, "manifest.json"));
  const m = parseManifest(JSON.parse(new TextDecoder().decode(manifestText)));
  const files = new Map<string, Uint8Array>([["manifest.json", manifestText]]);

  if (m.worker) {
    for (const [k, v] of await bundle(join(root, "src/worker.ts"), m.worker.entry, "neutral"))
      files.set(k, v);
    const w = await checkHandlers(m, files.get(m.worker.entry) as Uint8Array);
    const doc = openApi(m, w.routes);
    if (doc)
      files.set("openapi.json", new TextEncoder().encode(`${JSON.stringify(doc, null, 2)}\n`));
  }
  if (m.ui) {
    const entry = firstOf(root, ["src/ui.tsx", "src/ui.ts"]);
    if (!entry) throw new Error("the manifest has a ui section but there is no src/ui.ts(x)");
    for (const [k, v] of await bundle(entry, m.ui.entry, "browser")) files.set(k, v);
    if (m.ui.styles) files.set(m.ui.styles, await styles(root, join(root, "src/style.css")));
  }
  for (const dir of ["static", "locales", "db"]) copyDir(root, dir, files);
  files.set("checksums.sha256", new TextEncoder().encode(checksumsFile(files)));

  const zip = writeDepx(files);
  return { ...checkPackage(zip), zip, fileName: `${m.slug}-${m.version}.depx` };
}

export async function buildToDisk(root: string): Promise<BuildResult & { path: string }> {
  const r = await buildProject(root);
  const path = join(root, r.fileName);
  writeFileSync(path, r.zip);
  return { ...r, path };
}
