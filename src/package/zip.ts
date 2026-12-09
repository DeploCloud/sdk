import { unzipSync, zipSync } from "fflate";
import { PackageError } from "./error.js";
import { LIMITS } from "./limits.js";

const TOP_FILES = new Set(["manifest.json", "openapi.json", "checksums.sha256", "signature.sig"]);
const TOP_DIRS = new Set(["dist", "worker", "static", "locales", "db"]);

interface Entry {
  name: string;
  size: number;
  symlink: boolean;
}

// Reads the central directory, so sizes and symlinks are known before anything is inflated.
function centralDirectory(zip: Uint8Array): Entry[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--)
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd === -1) throw new PackageError("size", "not a zip archive");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const entries: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || v.getUint32(p, true) !== 0x02014b50)
      throw new PackageError("size", "corrupt zip central directory");
    const host = v.getUint8(p + 5);
    const nameLen = v.getUint16(p + 28, true);
    const mode = v.getUint32(p + 38, true) >>> 16;
    entries.push({
      name: new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen)),
      size: v.getUint32(p + 24, true),
      symlink: host === 3 && (mode & 0xf000) === 0xa000,
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return entries;
}

export function assertSafePath(name: string): void {
  const parts = name.split("/");
  if (
    name.startsWith("/") ||
    name.includes("\\") ||
    /^[A-Za-z]:/.test(name) ||
    parts.some((s) => s === "" || s === "." || s === "..")
  )
    throw new PackageError("paths", `unsafe path "${name}"`);
  if (parts.length === 1 ? !TOP_FILES.has(name) : !TOP_DIRS.has(parts[0] as string))
    throw new PackageError("paths", `"${name}" is not allowed at the top level`);
}

// Steps 1 and 2 of the install checks: sizes, then paths, before trusting any content.
export function readDepx(zip: Uint8Array): Map<string, Uint8Array> {
  if (zip.length > LIMITS.archive)
    throw new PackageError("size", `archive over ${LIMITS.archive} bytes`);
  const entries = centralDirectory(zip).filter((e) => !e.name.endsWith("/"));
  const total = entries.reduce((n, e) => n + e.size, 0);
  if (entries.length > LIMITS.files)
    throw new PackageError("size", `more than ${LIMITS.files} files`);
  if (total > LIMITS.unpacked)
    throw new PackageError("size", `unpacked size over ${LIMITS.unpacked} bytes`);
  if (total > zip.length * LIMITS.ratio)
    throw new PackageError("size", `compression ratio over ${LIMITS.ratio}:1`);
  for (const e of entries) {
    if (e.symlink) throw new PackageError("paths", `"${e.name}" is a symlink`);
    assertSafePath(e.name);
  }
  // Inflation writes into a buffer of the declared size, so a lying header cannot grow past the checks above.
  const out = unzipSync(zip, { filter: (f) => !f.name.endsWith("/") });
  return new Map(Object.entries(out));
}

export function writeDepx(files: Map<string, Uint8Array>): Uint8Array {
  const sorted = [...files.keys()].sort();
  return zipSync(Object.fromEntries(sorted.map((k) => [k, files.get(k) as Uint8Array])), {
    level: 9,
    mtime: new Date("2026-01-01T00:00:00Z"),
  });
}
