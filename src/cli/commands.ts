import { createPublicKey } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { type Manifest, parseManifest, SLUG } from "../manifest/schema.js";
import { type CheckResult, checkPackage, checksumsFile, signPackage } from "../package/check.js";
import { writeZip } from "../package/zip.js";
import { projectFiles } from "./templates.js";

// QuickJS speaks ES2020; the page gets the same target so both bundles behave alike.
const TARGET = "es2020";
const PACKED_DIRS = ["dist", "worker", "static", "locales", "db"];

export function init(
  cwd: string,
  slug: string | undefined,
  ui: boolean,
  worker: boolean,
  sdkVersion: string,
): string {
  if (!slug || !SLUG.test(slug))
    throw new Error("init needs a slug matching ^[a-z0-9][a-z0-9-]{2,47}$");
  if (!ui && !worker) throw new Error("an extension needs a UI, a worker or both");
  const root = join(cwd, slug);
  if (existsSync(root)) throw new Error(`${root} already exists`);
  for (const [path, content] of Object.entries(projectFiles({ slug, ui, worker, sdkVersion }))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return `Created ${slug}/. Next: cd ${slug}, install, then deplo-ext build && deplo-ext pack`;
}

export function readManifest(root: string): Manifest {
  const path = join(root, "manifest.json");
  if (!existsSync(path)) throw new Error(`no manifest.json in ${root}`);
  const r = parseManifest(JSON.parse(readFileSync(path, "utf8")));
  if (!r.ok) throw new Error(`manifest.json is invalid:\n  ${r.errors.join("\n  ")}`);
  return r.manifest;
}

async function bundle(input: string, entry: string, platform: "browser" | "neutral", root: string) {
  if (!existsSync(input)) throw new Error(`${relative(root, input)} is missing`);
  const { build } = await import("rolldown").catch(() => {
    throw new Error("build needs rolldown: bun add -d rolldown");
  });
  const { output } = await build({
    input,
    platform,
    write: false,
    logLevel: "silent",
    transform: { target: TARGET },
    output: {
      format: "esm",
      minify: true,
      // Deplo loads the worker's one file: a second one could never be read.
      codeSplitting: platform === "browser",
      entryFileNames: basename(entry),
      chunkFileNames: "[name]-[hash].mjs",
    },
  });
  const own = new Set(output.map((o) => o.fileName));
  for (const o of output) {
    const imports = (o.type === "chunk" ? [...o.imports, ...o.dynamicImports] : []).filter(
      (i) => platform === "neutral" || !own.has(i),
    );
    if (imports.length)
      throw new Error(
        platform === "neutral"
          ? `the worker imports ${imports.join(", ")}: it runs without Node or npm`
          : `the page imports ${imports.join(", ")}, which is not installed`,
      );
    const path = join(root, dirname(entry), o.fileName);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, o.type === "chunk" ? o.code : o.source);
  }
}

const CSS_IMPORT =
  /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|@import\b((?:"[^"]*"|'[^']*'|\([^)]*\)|[^;"'(])*);?/gi;
const CSS_FILE = /^\s*(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^"'()\s]+))\s*\)?\s*$/i;

/** A style sheet with every `@import` replaced by the file it names: Deplo links only one. */
function styles(root: string, path: string, from: string[] = []): string {
  const name = relative(root, path);
  if (from.includes(path)) throw new Error(`${name} imports itself`);
  const css = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  return css.replace(CSS_IMPORT, (found, what?: string) => {
    if (what === undefined) return found;
    const file = CSS_FILE.exec(what)?.slice(1).find(Boolean);
    if (!file || /^(\/|[a-z][a-z\d+.-]*:)/i.test(file))
      throw new Error(`${name}: ${found} is refused, @import takes only a file of the extension`);
    const next = join(dirname(path), file);
    if (!existsSync(next)) throw new Error(`${name} imports ${file}, which is missing`);
    return styles(root, next, [...from, path]);
  });
}

/** Bundles src/worker.ts, src/ui.ts and src/style.css into the paths the manifest declares. */
export async function buildProject(root: string): Promise<string> {
  const m = readManifest(root);
  const built: string[] = [];
  if (m.worker) {
    rmSync(join(root, "worker"), { recursive: true, force: true });
    await bundle(join(root, "src/worker.ts"), m.worker.entry, "neutral", root);
    built.push(m.worker.entry);
  }
  if (m.ui) {
    rmSync(join(root, "dist"), { recursive: true, force: true });
    await bundle(join(root, "src/ui.ts"), m.ui.entry, "browser", root);
    built.push(m.ui.entry);
    if (m.ui.styles) {
      mkdirSync(dirname(join(root, m.ui.styles)), { recursive: true });
      writeFileSync(join(root, m.ui.styles), styles(root, join(root, "src/style.css")));
      built.push(m.ui.styles);
    }
  }
  return `Built ${built.join(", ")}`;
}

function collect(root: string, dir: string, files: Map<string, Uint8Array>): void {
  const abs = join(root, dir);
  if (!existsSync(abs)) return;
  for (const name of readdirSync(abs, { recursive: true, encoding: "utf8" })) {
    const path = join(abs, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error(`${relative(root, path)} is a symlink`);
    if (stat.isFile()) files.set(relative(root, path).split("\\").join("/"), readFileSync(path));
  }
}

export const packageName = (m: Manifest) => `${m.slug}-${m.version}.depx`;

/** Writes checksums.sha256 into a new .depx, and only writes it once it passes the checks. */
export function packProject(root: string): { path: string; result: CheckResult } {
  const m = readManifest(root);
  const files = new Map<string, Uint8Array>([
    ["manifest.json", readFileSync(join(root, "manifest.json"))],
  ]);
  for (const dir of PACKED_DIRS) collect(root, dir, files);
  files.set("checksums.sha256", new TextEncoder().encode(checksumsFile(files)));
  const zip = writeZip(files);
  const path = join(root, packageName(m));
  const result = checkPackage(zip, { deploVersion: null });
  if (result.ok) writeFileSync(path, zip);
  return { path, result };
}

/** Runs the install checks on a .depx file. */
export function checkFile(
  path: string,
  deploVersion: string | null,
  publicKeyPem?: string,
): CheckResult {
  return checkPackage(new Uint8Array(readFileSync(path)), {
    deploVersion,
    publicKey: publicKeyPem,
  });
}

// Someone may pass the key itself where its path goes: an error must not repeat what it was given.
export function readUnnamed(path: string, what: string): Buffer {
  try {
    return readFileSync(path);
  } catch {
    throw new Error(`cannot read ${what}`);
  }
}

/** Signs a .depx in place with the Ed25519 private key in the PEM file at `keyPath`. */
export function signFile(path: string, keyPath: string): CheckResult {
  const zip = new Uint8Array(readUnnamed(path, "the .depx file"));
  const pem = readUnnamed(keyPath, "the --key-file: it takes the path of a PEM file").toString();
  const signed = signPackage(zip, pem);
  writeFileSync(path, signed);
  return checkPackage(signed, { deploVersion: null, publicKey: createPublicKey(pem) });
}

export function describe(r: CheckResult): string {
  if (!r.ok) return `check failed (${r.check}): ${r.message}`;
  const trust = r.verified ? "signature verified" : "not verified";
  return `${r.manifest.slug}@${r.manifest.version}: all checks passed, ${r.files.length} files, ${trust}`;
}
