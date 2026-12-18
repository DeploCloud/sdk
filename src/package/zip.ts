import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { Failure } from "./failure.js";

/** One file of the archive as its central directory describes it, before any inflating. */
export interface Entry {
  name: string;
  size: number;
  compressedSize: number;
  method: number;
  encrypted: boolean;
  symlink: boolean;
  offset: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const UNIX = 3;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const utf8 = new TextDecoder("utf-8", { fatal: true });

const corrupt = (why: string) => new Failure("size", `not a valid zip archive: ${why}`);

/** Reads the central directory, so sizes, names and symlinks are known before inflating. */
export function readEntries(zip: Uint8Array): Entry[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--)
    if (v.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw corrupt("no end of central directory");
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  let p = v.getUint32(eocd + 16, true);
  if (
    v.getUint16(eocd + 4, true) ||
    v.getUint16(eocd + 6, true) ||
    v.getUint16(eocd + 8, true) !== count
  )
    throw corrupt("multi-disk archives are not supported");
  if (count === 0xffff || p === 0xffffffff) throw corrupt("ZIP64 is not supported");
  if (p + cdSize > eocd) throw corrupt("central directory out of bounds");

  const entries: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || v.getUint32(p, true) !== CENTRAL) throw corrupt("bad central directory");
    const nameLen = v.getUint16(p + 28, true);
    if (p + 46 + nameLen > eocd) throw corrupt("bad central directory");
    let name: string;
    try {
      name = utf8.decode(zip.subarray(p + 46, p + 46 + nameLen));
    } catch {
      throw new Failure("paths", "a file name is not valid UTF-8");
    }
    const mode = v.getUint32(p + 38, true) >>> 16;
    entries.push({
      name,
      method: v.getUint16(p + 10, true),
      encrypted: (v.getUint16(p + 8, true) & 1) === 1,
      compressedSize: v.getUint32(p + 20, true),
      size: v.getUint32(p + 24, true),
      symlink: v.getUint8(p + 5) === UNIX && (mode & S_IFMT) === S_IFLNK,
      offset: v.getUint32(p + 42, true),
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return entries;
}

/** Inflates one entry, never past the size its central directory declares. */
export function inflateEntry(zip: Uint8Array, e: Entry): Uint8Array {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  if (e.offset + 30 > zip.length || v.getUint32(e.offset, true) !== LOCAL)
    throw corrupt(`bad local header for "${e.name}"`);
  const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
  if (start + e.compressedSize > zip.length) throw corrupt(`"${e.name}" runs past the archive`);
  if (e.encrypted) throw corrupt(`"${e.name}" is encrypted`);
  const data = zip.subarray(start, start + e.compressedSize);
  let out: Uint8Array;
  if (e.method === 0) out = data;
  else if (e.method === 8) {
    try {
      out = inflateRawSync(data, { maxOutputLength: Math.max(e.size, 1) });
    } catch {
      throw new Failure("size", `"${e.name}" inflates past its declared size or is corrupt`);
    }
  } else throw corrupt(`"${e.name}" uses compression method ${e.method}`);
  if (out.length !== e.size)
    throw new Failure("size", `"${e.name}" does not match its declared size`);
  return out;
}

/** Writes a deterministic zip: sorted names, fixed timestamps, deflate only where it helps. */
export function writeZip(files: Map<string, Uint8Array>): Uint8Array {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const name of [...files.keys()].sort()) {
    const raw = files.get(name) as Uint8Array;
    const deflated = deflateRawSync(raw, { level: 9 });
    const stored = deflated.length >= raw.length;
    const data = stored ? raw : deflated;
    const nameBytes = new TextEncoder().encode(name);
    const common = (h: DataView, at: number) => {
      h.setUint16(at, 20, true); // version needed
      h.setUint16(at + 2, 0x0800, true); // UTF-8 names
      h.setUint16(at + 4, stored ? 0 : 8, true);
      h.setUint32(at + 6, 0x00210000, true); // 1980-01-01 00:00
      h.setUint32(at + 10, crc32(raw), true);
      h.setUint32(at + 14, data.length, true);
      h.setUint32(at + 18, raw.length, true);
      h.setUint16(at + 22, nameBytes.length, true);
    };
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, LOCAL, true);
    common(lv, 4);
    lh.set(nameBytes, 30);
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, CENTRAL, true);
    cv.setUint16(4, 20, true); // version made by
    common(cv, 6);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    local.push(lh, data);
    central.push(ch);
    offset += lh.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, EOCD, true);
  ev.setUint16(8, files.size, true);
  ev.setUint16(10, files.size, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return concat([...local, ...central, end]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
