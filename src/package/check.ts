import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";
import { LOCALES } from "../manifest/catalog.js";
import { parseDbSchema } from "../manifest/db.js";
import { type Manifest, parseManifest } from "../manifest/schema.js";
import { compareSemver, SEMVER } from "../manifest/semver.js";
import { type CheckName, Failure } from "./failure.js";
import { LIMITS } from "./limits.js";
import { codeFinding } from "./scan.js";
import { type Entry, inflateEntry, readEntries, writeZip } from "./zip.js";

const TOP_FILES = ["manifest.json", "checksums.sha256", "signature.sig"];
const TOP_DIRS = ["dist", "worker", "static", "locales", "db"];
const UNHASHED = ["checksums.sha256", "signature.sig"];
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

/** Deplo's install checks 1 to 7 on a .depx, in order; the first failure stops. */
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
    checkStatic(files);
    checkCode(files);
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
  // Not counted, or a package at the limit could not be signed.
  const count = entries.filter((e) => e.name !== "signature.sig").length;
  if (count > LIMITS.files)
    throw new Failure("size", `${count} files, over the limit of ${LIMITS.files}`);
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
  const dirs = new Set<string>();
  for (const e of entries) {
    const parts = (isDir(e) ? e.name.slice(0, -1) : e.name).split("/");
    if (
      e.name.startsWith("/") ||
      e.name.includes("\\") ||
      /^[A-Za-z]:/.test(e.name) ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a name is what it refuses
      /[\0-\x1f\x7f]/.test(e.name) ||
      parts.some((s) => s === "" || s === "." || s === "..")
    )
      throw new Failure("paths", `unsafe path "${e.name}"`);
    // What Linux takes in one name, and in a path with room for the folder it is unpacked in.
    if (Buffer.byteLength(e.name) > 1024 || parts.some((s) => Buffer.byteLength(s) > 255))
      throw new Failure("paths", `"${e.name.slice(0, 100)}…" is too long a path`);
    if (e.symlink) throw new Failure("paths", `"${e.name}" is a symlink`);
    if (seen.has(e.name)) throw new Failure("paths", `"${e.name}" appears twice`);
    seen.add(e.name);
    for (let n = isDir(e) ? parts.length : parts.length - 1; n > 0; n--)
      dirs.add(parts.slice(0, n).join("/"));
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
  for (const name of dirs)
    if (seen.has(name)) throw new Failure("paths", `"${name}" is both a file and a folder`);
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

/** The package with signature.sig made by `privateKey`, in place of any it had; it must pass the checks. */
export function signPackage(zip: Uint8Array, privateKey: KeyObject | string): Uint8Array {
  const key = ed25519Private(privateKey);
  // Before the files are zipped again: that would turn a refused entry, like a symlink, into a good one.
  const checked = checkPackage(zip, { deploVersion: null });
  if (!checked.ok) throw new Error(`check failed (${checked.check}): ${checked.message}`);
  const files = new Map(checked.contents);
  files.set("signature.sig", new Uint8Array(sign(null, signedPayload(files), key)));
  const signed = writeZip(files);
  const result = checkPackage(signed, { deploVersion: null, publicKey: createPublicKey(key) });
  if (!result.ok) throw new Error(`check failed (${result.check}): ${result.message}`);
  return signed;
}

// One message for every bad key and no cause: neither may carry a piece of it.
function ed25519Private(given: KeyObject | string): KeyObject {
  try {
    const key = typeof given === "string" ? createPrivateKey(given) : given;
    if (key.type === "private" && key.asymmetricKeyType === "ed25519") return key;
  } catch {}
  throw new TypeError("privateKey must be an unencrypted Ed25519 private key in PEM");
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
  for (const path of [
    m.ui?.entry,
    m.ui?.styles,
    m.ui?.icon,
    ...(m.ui?.pages ?? []).map((p) => p.icon),
    m.worker?.entry,
  ])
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
    ...(m.webhooks ?? []).map((w) => `webhooks.${w.id}.label`),
    ...Object.entries(m.slots ?? {}).flatMap(([name, s]) => [
      `slots.${name}.title`,
      ...(s?.actions ?? []).map((a) => `slots.${name}.${"page" in a ? a.page : a.function}`),
    ]),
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

const STATIC_TYPES = "a PNG, WebP, JPEG, SVG, WOFF2 or JSON file";
const startsWith = (b: Uint8Array, sig: string | number[], at = 0) =>
  [...(typeof sig === "string" ? Buffer.from(sig, "latin1") : sig)].every(
    (x, i) => b[at + i] === x,
  );
const isJson = (b: Uint8Array) => {
  try {
    JSON.parse(utf8.decode(b));
    return true;
  } catch {
    return false;
  }
};
const MAGIC: Record<string, [string, (b: Uint8Array) => boolean]> = {
  png: ["PNG", (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  jpg: ["JPEG", (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  jpeg: ["JPEG", (b) => startsWith(b, [0xff, 0xd8, 0xff])],
  webp: ["WebP", (b) => startsWith(b, "RIFF") && startsWith(b, "WEBP", 8)],
  woff2: ["WOFF2", (b) => startsWith(b, "wOF2")],
  json: ["JSON", isJson],
  svg: ["SVG", (b) => svgText(b) !== null],
};

/** Check 6: static/ holds only the seven types, each file's bytes match its name, no active SVG. */
function checkStatic(files: Map<string, Uint8Array>): void {
  for (const [name, bytes] of files) {
    if (!name.startsWith("static/")) continue;
    const base = name.slice(name.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
    const magic = Object.hasOwn(MAGIC, ext) ? MAGIC[ext] : undefined;
    if (!magic) throw new Failure("static", `"${name}" is not ${STATIC_TYPES}`);
    const [type, matches] = magic;
    if (!matches(bytes))
      throw new Failure(
        "static",
        `"${name}" is not really ${type}: its content does not match its name`,
      );
    const active = type === "SVG" && svgActive(svgText(bytes) as string);
    if (active) throw new Failure("static", `"${name}" is an SVG with ${active}`);
  }
}

const SCRIPT = /\.(?:js|mjs|cjs)$/i;
const text = new TextDecoder();

/** Check 7: no eval, new Function or remote import in the JavaScript of dist/ and worker/. */
function checkCode(files: Map<string, Uint8Array>): void {
  for (const [name, bytes] of files) {
    if (!/^(dist|worker)\//.test(name) || !SCRIPT.test(name)) continue;
    const found = codeFinding(text.decode(bytes));
    if (found) throw new Failure("code", `"${name}" uses ${found}`);
  }
}

/** The SVG's text when its root element, after any declaration, comments and doctype, is <svg>. */
function svgText(b: Uint8Array): string | null {
  let s: string;
  try {
    s = utf8.decode(b).replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
  let i = 0;
  for (;;) {
    while (/\s/.test(s[i] ?? "")) i++;
    const close = s.startsWith("<?", i)
      ? "?>"
      : s.startsWith("<!--", i)
        ? "-->"
        : s.slice(i, i + 9).toUpperCase() === "<!DOCTYPE"
          ? ">"
          : null;
    if (!close) break;
    const end = s.indexOf(close, i + 2);
    if (end < 0) return null;
    i = end + close.length;
  }
  return /^<svg[\s>/]/i.test(s.slice(i, i + 5)) ? s : null;
}

// A link may only point inside the file or carry an image inline.
const external = (target: string) => {
  const t = target.trim().replace(/^["']/, "").toLowerCase();
  return !t.startsWith("#") && !t.startsWith("data:image/");
};
const space = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
const local = (name: string) => name.slice(name.lastIndexOf(":") + 1).toLowerCase();

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** A browser reads `&#117;rl(` as `url(` and `&quot;` as a quote: so do the checks below. */
const plain = (t: string) =>
  t.replace(/&(?:#(?:x([0-9a-f]+)|([0-9]+))|(amp|lt|gt|quot|apos));/gi, (ref, hex, dec, name) => {
    if (name) return NAMED[name] ?? ref;
    const code = hex ? Number.parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : ref;
  });

/** The same of CSS: `u\72l(` is `url(`, `@\69mport` is `@import`. */
const unescapeCss = (t: string) =>
  t.replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (ref, hex, char) => {
    const code = hex ? Number.parseInt(hex, 16) : 0;
    return hex ? (code <= 0x10ffff ? String.fromCodePoint(code) : ref) : char;
  });

/** What makes an SVG active: a script, an event handler, foreignObject or an external link. */
function svgActive(s: string): string | null {
  const lower = unescapeCss(plain(s)).toLowerCase();
  // Entity and default-attribute declarations could add any of the below out of sight.
  if (lower.includes("<!entity") || lower.includes("<!attlist"))
    return "an <!ENTITY> or <!ATTLIST> declaration";
  if (lower.includes("@import")) return "an external link (@import)";
  for (let at = lower.indexOf("url("); at >= 0; at = lower.indexOf("url(", at + 4))
    if (external(lower.slice(at + 4, at + 260).split(")")[0] as string))
      return "an external link (url())";
  // One linear pass over the tags; attribute values are read whole, so a ">" in one is no end.
  const name = (at: number) => {
    let end = at;
    while (end < s.length && !space(s[end]) && !"/>=<".includes(s[end] as string)) end++;
    return s.slice(at, end);
  };
  for (let i = s.indexOf("<"); i >= 0; i = s.indexOf("<", i)) {
    const skip = s.startsWith("<!--", i) ? "-->" : s.startsWith("<![CDATA[", i) ? "]]>" : null;
    if (skip || s[i + 1] === "!" || s[i + 1] === "?") {
      const end = s.indexOf(skip ?? ">", i);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    const tag = name(i + 1);
    i += 1 + tag.length;
    if (local(tag) === "script") return "a <script>";
    if (local(tag) === "foreignobject") return "a <foreignObject>";
    for (;;) {
      while (space(s[i]) || s[i] === "/") i++;
      if (i >= s.length || s[i] === ">" || s[i] === "<") break;
      const attr = name(i) || (s[i] as string);
      i += attr.length;
      while (space(s[i])) i++;
      let value = "";
      if (s[i] === "=") {
        i++;
        while (space(s[i])) i++;
        const quote = s[i] === '"' || s[i] === "'" ? s[i] : null;
        let end = quote ? s.indexOf(quote, i + 1) : i;
        if (end < 0) end = s.length;
        if (!quote) while (end < s.length && !space(s[end]) && s[end] !== ">") end++;
        value = s.slice(quote ? i + 1 : i, end);
        i = quote ? end + 1 : end;
      }
      if (local(attr).startsWith("on")) return `an event handler (${attr})`;
      if (local(attr) === "href" && external(plain(value))) return `an external link (${attr})`;
    }
  }
  return null;
}
