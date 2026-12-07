import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { build as rolldown } from "rolldown";
import { parseManifest } from "../manifest/schema.js";
import { type CheckResult, checkPackage, checksumsFile } from "./check.js";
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
    transform: { target: TARGET },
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

export interface BuildResult extends CheckResult {
  zip: Uint8Array;
  fileName: string;
}

// Sources by convention: src/worker.ts, src/ui.ts, src/style.css; static/ and migrations/ as they are.
export async function buildProject(root: string): Promise<BuildResult> {
  const manifestText = readFileSync(join(root, "manifest.json"));
  const m = parseManifest(JSON.parse(new TextDecoder().decode(manifestText)));
  const files = new Map<string, Uint8Array>([["manifest.json", manifestText]]);

  if (m.worker)
    for (const [k, v] of await bundle(join(root, "src/worker.ts"), m.worker.entry, "neutral"))
      files.set(k, v);
  if (m.ui) {
    for (const [k, v] of await bundle(join(root, "src/ui.ts"), m.ui.entry, "browser"))
      files.set(k, v);
    if (m.ui.styles) files.set(m.ui.styles, readFileSync(join(root, "src/style.css")));
  }
  copyDir(root, "static", files);
  copyDir(root, "migrations", files);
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
