import { createHash } from "node:crypto";
import { type DbSchema, parseDbSchema } from "../manifest/db.js";
import { localeProblems } from "../manifest/locales.js";
import { type Manifest, parseManifest } from "../manifest/schema.js";
import { PackageError } from "./error.js";
import { LIMITS } from "./limits.js";
import { readDepx } from "./zip.js";

const text = (b: Uint8Array) => new TextDecoder().decode(b);
export const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const UNHASHED = new Set(["checksums.sha256", "signature.sig"]);

export function checksumsFile(files: Map<string, Uint8Array>): string {
  return [...files.keys()]
    .filter((k) => !UNHASHED.has(k))
    .sort()
    .map((k) => `${sha256(files.get(k) as Uint8Array)}  ${k}\n`)
    .join("");
}

function checkChecksums(files: Map<string, Uint8Array>): void {
  const raw = files.get("checksums.sha256");
  if (!raw) throw new PackageError("checksums", "checksums.sha256 is missing");
  const listed = new Map<string, string>();
  for (const line of text(raw).split("\n").filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) throw new PackageError("checksums", `malformed line "${line}"`);
    listed.set(m[2] as string, m[1] as string);
  }
  for (const [name, bytes] of files) {
    if (UNHASHED.has(name)) continue;
    const want = listed.get(name);
    if (!want) throw new PackageError("checksums", `"${name}" is not listed`);
    if (want !== sha256(bytes))
      throw new PackageError("checksums", `"${name}" does not match its hash`);
    listed.delete(name);
  }
  const missing = [...listed.keys()][0];
  if (missing) throw new PackageError("checksums", `"${missing}" is listed but missing`);
}

function checkManifest(files: Map<string, Uint8Array>): Manifest {
  const raw = files.get("manifest.json");
  if (!raw) throw new PackageError("manifest", "manifest.json is missing");
  if (raw.length > LIMITS.manifest) throw new PackageError("manifest", "manifest.json over 64 KB");
  let m: Manifest;
  try {
    m = parseManifest(JSON.parse(text(raw)));
  } catch (e) {
    throw new PackageError("manifest", (e as Error).message);
  }
  const under = (dir: string) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`));
  const size = (dir: string) => under(dir).reduce((n, k) => n + (files.get(k)?.length ?? 0), 0);
  const need = (path: string | undefined) => {
    if (path && !files.has(path))
      throw new PackageError("manifest", `"${path}" is declared but missing`);
  };
  if (under("dist").length && !m.ui) throw new PackageError("manifest", "dist/ needs a ui section");
  if (under("worker").length && !m.worker)
    throw new PackageError("manifest", "worker/ needs a worker section");
  need(m.ui?.entry);
  need(m.ui?.styles);
  need(m.ui?.icon);
  need(m.worker?.entry);
  const doc = files.get("openapi.json");
  if (doc && !m.routes?.length) throw new PackageError("manifest", "openapi.json needs routes");
  if (doc && !/"openapi":\s*"3\.1\.0"/.test(text(doc)))
    throw new PackageError("manifest", "openapi.json is not an OpenAPI 3.1 document");
  if (size("dist") > LIMITS.dist) throw new PackageError("manifest", "dist/ over 1.5 MB");
  if (size("worker") > LIMITS.worker) throw new PackageError("manifest", "worker/ over 2 MB");
  return m;
}

function parseJson(step: "locales" | "db", name: string, b: Uint8Array): unknown {
  try {
    return JSON.parse(text(b));
  } catch {
    throw new PackageError(step, `${name} is not valid JSON`);
  }
}

function checkLocales(m: Manifest, files: Map<string, Uint8Array>): void {
  const locales = new Map<string, unknown>();
  for (const [name, b] of files)
    if (name.startsWith("locales/")) locales.set(name, parseJson("locales", name, b));
  const problem = localeProblems(m, locales)[0];
  if (problem) throw new PackageError("locales", problem);
}

function checkDb(m: Manifest, files: Map<string, Uint8Array>): DbSchema | null {
  const extra = [...files.keys()].find((k) => k.startsWith("db/") && k !== "db/schema.json");
  if (extra) throw new PackageError("db", `"${extra}": db/ holds only schema.json`);
  const raw = files.get("db/schema.json");
  let db: DbSchema | null = null;
  if (raw) {
    try {
      db = parseDbSchema(parseJson("db", "db/schema.json", raw));
    } catch (e) {
      throw new PackageError("db", (e as Error).message);
    }
    if (!m.permissions.some((p) => p === "storage.read" || p === "storage.write"))
      throw new PackageError("db", "tables need the storage.read or storage.write permission");
  }
  for (const r of m.routes ?? []) {
    if (!r.auth) continue;
    const [t, c] = r.auth.bearer.split(".") as [string, string];
    const col = db?.tables[t]?.columns[c];
    if (col?.type !== "text")
      throw new PackageError(
        "db",
        `${r.method} ${r.path}: "${r.auth.bearer}" is not a text column`,
      );
  }
  return db;
}

const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  png: (b) => b[0] === 0x89 && text(b.subarray(1, 4)) === "PNG",
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => text(b.subarray(0, 4)) === "RIFF" && text(b.subarray(8, 12)) === "WEBP",
  woff2: (b) => text(b.subarray(0, 4)) === "wOF2",
  svg: (b) => /<svg[\s>]/.test(text(b)),
  json: (b) => {
    try {
      JSON.parse(text(b));
      return true;
    } catch {
      return false;
    }
  },
};
MAGIC.jpeg = MAGIC.jpg as (b: Uint8Array) => boolean;
const SVG_UNSAFE =
  /<script|<foreignObject|\son[a-z]+\s*=|(?:xlink:)?href\s*=\s*["']?\s*(?:https?:|\/\/|javascript:|data:)/i;

function checkStatic(files: Map<string, Uint8Array>): void {
  for (const [name, b] of files) {
    if (!name.startsWith("static/")) continue;
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    const magic = MAGIC[ext];
    if (!magic) throw new PackageError("static", `"${name}": .${ext} is not allowed`);
    if (b.length > LIMITS.staticFile) throw new PackageError("static", `"${name}" over 512 KB`);
    if (!magic(b)) throw new PackageError("static", `"${name}" is not a real .${ext}`);
    if (ext === "svg" && SVG_UNSAFE.test(text(b)))
      throw new PackageError("static", `"${name}" has scripts, handlers or external links`);
  }
}

// A filter on top of the sandbox, not the boundary itself.
const FORBIDDEN: [RegExp, string][] = [
  [/(?<![\w$.])eval\s*\(/, "eval"],
  [/\bnew\s+Function\s*\(/, "new Function"],
  [/\bimport\s*\(\s*["'`](?:https?:)?\/\//, "remote import"],
  [/\bfrom\s*["'](?:https?:)?\/\//, "remote import"],
];

function checkAnalysis(files: Map<string, Uint8Array>): void {
  for (const [name, b] of files) {
    if (!/^(dist|worker)\/.*\.m?js$/.test(name)) continue;
    const src = text(b);
    for (const [re, what] of FORBIDDEN)
      if (re.test(src)) throw new PackageError("analysis", `"${name}" uses ${what}`);
  }
}

export interface CheckResult {
  manifest: Manifest;
  db: DbSchema | null;
  files: Map<string, Uint8Array>;
  // The signature is Deplo's job; check never claims a package is verified.
  signed: boolean;
}

// Deplo's install checks in order, signature excluded; the first failure throws a PackageError.
export function checkPackage(zip: Uint8Array): CheckResult {
  const files = readDepx(zip);
  checkChecksums(files);
  const manifest = checkManifest(files);
  checkLocales(manifest, files);
  const db = checkDb(manifest, files);
  checkStatic(files);
  checkAnalysis(files);
  return { manifest, db, files, signed: files.has("signature.sig") };
}
