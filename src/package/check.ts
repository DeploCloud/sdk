import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto";
import { parseDbSchema } from "../manifest/db.js";
import { type Manifest, parseManifest } from "../manifest/schema.js";
import { compareSemver, SEMVER } from "../manifest/semver.js";
import { type CheckName, Failure } from "./failure.js";
import { LIMITS } from "./limits.js";
import { type Entry, inflateEntry, readEntries } from "./zip.js";

const TOP_FILES = ["manifest.json", "checksums.sha256", "signature.sig"];
const TOP_DIRS = ["dist", "worker", "static", "locales", "db"];
const UNHASHED = ["checksums.sha256", "signature.sig"];
// Deplo's lib/i18n/locales.ts.
const LOCALES = ["en", "it", "es", "de", "fr", "pt-BR"];
const MB = (n: number) => `${+(n / 1024 / 1024).toFixed(2)} MB`;

export interface CheckOptions {
  /** The Deplo version to check `compat` against; `null` skips that one comparison. */
  deploVersion: string | null;
  /** The marketplace's Ed25519 public key; without it a signed package is not verified. */
  publicKey?: KeyObject | string;
}

export type CheckResult =
  | {
      ok: true;
      manifest: Manifest;
      /** True only when signature.sig is valid for `publicKey`. */
      verified: boolean;
      files: string[];
      contents: ReadonlyMap<string, Uint8Array>;
    }
  | { ok: false; check: CheckName; message: string };

/** Deplo's install checks 1 to 5 on a .depx, in order; the first failure stops. */
export function checkPackage(zip: Uint8Array, options: CheckOptions): CheckResult {
  if (options.deploVersion !== null && !SEMVER.test(options.deploVersion))
    throw new TypeError(`deploVersion "${options.deploVersion}" is not a semver version`);
  const { publicKey } = options;
  const key = typeof publicKey === "string" ? createPublicKey(publicKey) : publicKey;
  if (key && (key.type !== "public" || key.asymmetricKeyType !== "ed25519"))
    throw new TypeError("publicKey must be an Ed25519 public key");
  try {
    const entries = checkSizes(zip);
    checkPaths(entries);
    const files = new Map(
      entries.filter((e) => !isDir(e)).map((e) => [e.name, inflateEntry(zip, e)]),
    );
    checkChecksums(files);
    const verified = checkSignature(files, key);
    const manifest = checkManifest(files, options.deploVersion);
    return { ok: true, manifest, verified, files: [...files.keys()].sort(), contents: files };
  } catch (e) {
    if (e instanceof Failure) return { ok: false, check: e.check, message: e.message };
    throw e;
  }
}

const isDir = (e: Entry) => e.name.endsWith("/");

/** Check 1, on the central directory only: nothing is inflated yet. */
function checkSizes(zip: Uint8Array): Entry[] {
  if (zip.length > LIMITS.archive)
    throw new Failure("size", `the archive is ${MB(zip.length)}, over ${MB(LIMITS.archive)}`);
  const all = readEntries(zip);
  const entries = all.filter((e) => !isDir(e));
  if (entries.length > LIMITS.files)
    throw new Failure("size", `${entries.length} files, over the limit of ${LIMITS.files}`);
  const total = entries.reduce((n, e) => n + e.size, 0);
  if (total > LIMITS.unpacked)
    throw new Failure("size", `unpacked size ${MB(total)}, over ${MB(LIMITS.unpacked)}`);
  if (total > zip.length * LIMITS.ratio)
    throw new Failure("size", `compression ratio over ${LIMITS.ratio}:1, refused as a zip bomb`);
  const sum = (dir: string) =>
    entries.filter((e) => e.name.startsWith(`${dir}/`)).reduce((n, e) => n + e.size, 0);
  for (const [dir, limit] of [
    ["dist", LIMITS.dist],
    ["worker", LIMITS.worker],
  ] as const)
    if (sum(dir) > limit)
      throw new Failure("size", `${dir}/ is ${MB(sum(dir))}, over ${MB(limit)}`);
  for (const e of entries) {
    if (e.name === "manifest.json" && e.size > LIMITS.manifest)
      throw new Failure("size", "manifest.json is over 64 KB");
    if (/^(static|locales)\//.test(e.name) && e.size > LIMITS.staticFile)
      throw new Failure("size", `"${e.name}" is over 512 KB`);
  }
  return all;
}

/** Check 2: no traversal, no absolute paths, no symlinks, only the documented layout. */
function checkPaths(entries: Entry[]): void {
  const seen = new Set<string>();
  for (const e of entries) {
    const parts = (isDir(e) ? e.name.slice(0, -1) : e.name).split("/");
    if (
      e.name.startsWith("/") ||
      e.name.includes("\\") ||
      /^[A-Za-z]:/.test(e.name) ||
      parts.some((s) => s === "" || s === "." || s === "..")
    )
      throw new Failure("paths", `unsafe path "${e.name}"`);
    if (e.symlink) throw new Failure("paths", `"${e.name}" is a symlink`);
    if (seen.has(e.name)) throw new Failure("paths", `"${e.name}" appears twice`);
    seen.add(e.name);
    const top = parts.length === 1 && !isDir(e) ? TOP_FILES : TOP_DIRS;
    if (!top.includes(parts[0] as string))
      throw new Failure("paths", `"${e.name}" is outside the .depx layout`);
    const localeFile =
      !isDir(e) && parts.length === 2 && LOCALES.some((l) => parts[1] === `${l}.json`);
    if (parts[0] === "locales" && parts.length > 1 && !localeFile)
      throw new Failure(
        "paths",
        `"${e.name}" is not locales/<lang>.json, <lang> one of ${LOCALES.join(", ")}`,
      );
  }
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The checksums.sha256 of a set of files, in `sha256sum` format, sorted by path. */
export function checksumsFile(files: ReadonlyMap<string, Uint8Array>): string {
  return [...files.keys()]
    .filter((k) => !UNHASHED.includes(k))
    .sort()
    .map((k) => `${sha256(files.get(k) as Uint8Array)}  ${k}\n`)
    .join("");
}

/** Check 3: every file listed once with the right hash, nothing more and nothing less. */
function checkChecksums(files: Map<string, Uint8Array>): void {
  const raw = files.get("checksums.sha256");
  if (!raw) throw new Failure("checksums", "checksums.sha256 is missing");
  let lines: string[];
  try {
    lines = utf8.decode(raw).split("\n");
  } catch {
    throw new Failure("checksums", "checksums.sha256 is not valid UTF-8");
  }
  if (lines.at(-1) === "") lines.pop();
  const listed = new Map<string, string>();
  for (const line of lines) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) throw new Failure("checksums", `malformed line in checksums.sha256: "${line}"`);
    const [, hash, name] = m as unknown as [string, string, string];
    if (listed.has(name)) throw new Failure("checksums", `"${name}" is listed twice`);
    listed.set(name, hash);
  }
  for (const [name, bytes] of files) {
    if (UNHASHED.includes(name)) continue;
    const want = listed.get(name);
    if (!want) throw new Failure("checksums", `"${name}" is not listed in checksums.sha256`);
    if (want !== sha256(bytes))
      throw new Failure("checksums", `"${name}" does not match its checksum`);
    listed.delete(name);
  }
  for (const name of listed.keys())
    throw new Failure("checksums", `"${name}" is listed in checksums.sha256 but missing`);
}

/** The bytes signature.sig signs: manifest.json followed by checksums.sha256. */
export function signedPayload(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const manifest = files.get("manifest.json") ?? new Uint8Array();
  const checksums = files.get("checksums.sha256") ?? new Uint8Array();
  const out = new Uint8Array(manifest.length + checksums.length);
  out.set(manifest);
  out.set(checksums, manifest.length);
  return out;
}

/** Check 4: no signature is unverified, a signature that does not verify is rejected. */
function checkSignature(files: Map<string, Uint8Array>, key: KeyObject | undefined): boolean {
  const sig = files.get("signature.sig");
  if (!sig || !key) return false;
  if (!files.has("manifest.json"))
    throw new Failure("signature", "signature.sig is present but manifest.json is missing");
  if (sig.length !== 64 || !verify(null, signedPayload(files), key, sig))
    throw new Failure("signature", "signature.sig does not match the marketplace key");
  return true;
}

/** Check 5: the strict schema, compat against this Deplo, and the manifest matching the files. */
function checkManifest(files: Map<string, Uint8Array>, deploVersion: string | null): Manifest {
  const raw = files.get("manifest.json");
  if (!raw) throw new Failure("manifest", "manifest.json is missing");
  let json: unknown;
  try {
    json = JSON.parse(utf8.decode(raw));
  } catch {
    throw new Failure("manifest", "manifest.json is not valid UTF-8 JSON");
  }
  const parsed = parseManifest(json);
  if (!parsed.ok) throw new Failure("manifest", parsed.errors.join("; "));
  const m = parsed.manifest;

  const { deploMin, deploMax } = m.compat;
  if (deploVersion !== null) {
    if (compareSemver(deploVersion, deploMin) < 0)
      throw new Failure("manifest", `needs Deplo ${deploMin} or later, this is ${deploVersion}`);
    if (deploMax && compareSemver(deploVersion, deploMax) > 0)
      throw new Failure("manifest", `supports Deplo up to ${deploMax}, this is ${deploVersion}`);
  }

  const any = (dir: string) => [...files.keys()].some((k) => k.startsWith(`${dir}/`));
  if (!any("dist") && !any("worker"))
    throw new Failure("manifest", "the package has neither dist/ nor worker/");
  if (any("dist") !== Boolean(m.ui))
    throw new Failure(
      "manifest",
      m.ui ? "ui is declared but dist/ is empty" : "dist/ needs a ui section",
    );
  if (any("worker") !== Boolean(m.worker))
    throw new Failure(
      "manifest",
      m.worker ? "worker is declared but worker/ is empty" : "worker/ needs a worker section",
    );
  for (const path of [m.ui?.entry, m.ui?.styles, m.ui?.icon, m.worker?.entry])
    if (path && !files.has(path))
      throw new Failure("manifest", `"${path}" is declared but not in the package`);
  checkDbSchema(files);
  checkLocales(files, m);
  return m;
}

/** Part of check 5: each locales/<lang>.json is a flat map of manifest texts and free ui.* keys. */
function checkLocales(files: Map<string, Uint8Array>, m: Manifest): void {
  const keys = new Set([
    "name",
    "description",
    ...(m.user_permissions ?? []).map((u) => `permissions.${u.name}`),
    ...(m.ui?.pages ?? []).map((p) => `pages.${p.path}.title`),
    ...Object.keys(m.settings ?? {}).map((s) => `settings.${s}.label`),
  ]);
  for (const [name, raw] of files) {
    if (!name.startsWith("locales/")) continue;
    let json: unknown;
    try {
      json = JSON.parse(utf8.decode(raw));
    } catch {
      throw new Failure("manifest", `${name} is not valid UTF-8 JSON`);
    }
    if (!json || typeof json !== "object" || Array.isArray(json))
      throw new Failure("manifest", `${name} is not a JSON object`);
    for (const [key, value] of Object.entries(json)) {
      if (typeof value !== "string")
        throw new Failure("manifest", `${name}: "${key}" is not a string`);
      if (!key.startsWith("ui.") && !keys.has(key))
        throw new Failure(
          "manifest",
          `${name}: "${key}" is not a text of the manifest or a ui.* key`,
        );
    }
  }
}

/** Part of check 5: db/schema.json, when present, is a valid storage schema. */
function checkDbSchema(files: Map<string, Uint8Array>): void {
  const raw = files.get("db/schema.json");
  if (!raw) return;
  let json: unknown;
  try {
    json = JSON.parse(utf8.decode(raw));
  } catch {
    throw new Failure("manifest", "db/schema.json is not valid UTF-8 JSON");
  }
  const parsed = parseDbSchema(json);
  if (!parsed.ok) throw new Failure("manifest", `db/schema.json: ${parsed.errors.join("; ")}`);
}
