import { randomUUID } from "node:crypto";
import { type DbSchema, primaryKey } from "../manifest/db.js";
import { DeploError, type ErrorCode } from "../v1/errors.js";
import type { DbOp, Ops, Row, Scalar, Where } from "../v1/types.js";
import { keepRows } from "./log-policy.js";
import type { DecisionLog, DecisionRow, ExtStore, HostStore, Run } from "./types.js";

const fail = (code: ErrorCode, message: string): never => {
  throw new DeploError(code, message);
};

const SEALED = "sealed:";
export const MAX_LIMIT = 200;

export function matches(row: Row, where: Where<Row> | undefined): boolean {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (k === "or") {
      if (!(cond as Where<Row>[]).some((w) => matches(row, w))) return false;
      continue;
    }
    const v = row[k] ?? null;
    if (cond === null || typeof cond !== "object") {
      if (v !== cond) return false;
      continue;
    }
    const o = cond as Ops<Scalar>;
    const cmp = (x: Scalar) => (v === null || x === null ? Number.NaN : v < x ? -1 : v > x ? 1 : 0);
    if ("ne" in o && v === o.ne) return false;
    if (o.in && !o.in.includes(v)) return false;
    if (o.gt !== undefined && !(cmp(o.gt) > 0)) return false;
    if (o.gte !== undefined && !(cmp(o.gte) >= 0)) return false;
    if (o.lt !== undefined && !(cmp(o.lt) < 0)) return false;
    if (o.lte !== undefined && !(cmp(o.lte) <= 0)) return false;
    if (
      o.contains !== undefined &&
      !String(v ?? "")
        .toLowerCase()
        .includes(o.contains.toLowerCase())
    )
      return false;
  }
  return true;
}

const JS_TYPE = {
  text: "string",
  secret: "string",
  timestamp: "string",
  integer: "number",
  boolean: "boolean",
} as const;

// ext_<slug> in memory, with the rules Postgres enforces in the real store: columns, types, keys.
export function memoryExtStore(
  initial: DbSchema | null,
): ExtStore & { tables: Map<string, Row[]> } {
  let schema = initial;
  const tables = new Map<string, Row[]>();
  const def = (t: string) => schema?.tables[t] ?? fail("NOT_FOUND", `no table "${t}"`);

  const check = (t: string, row: Row): Row => {
    const cols = def(t).columns;
    const out: Row = {};
    for (const k of Object.keys(row)) if (!cols[k]) fail("BAD_INPUT", `${t}: no column "${k}"`);
    for (const [k, c] of Object.entries(cols)) {
      const v = row[k] === undefined ? (c.default ?? null) : row[k];
      if (v === null && !c.nullable) fail("BAD_INPUT", `${t}.${k} is required`);
      if (v !== null && typeof v !== JS_TYPE[c.type])
        fail("BAD_INPUT", `${t}.${k} must be a ${c.type}`);
      if (c.type === "integer" && v !== null && !Number.isInteger(v))
        fail("BAD_INPUT", `${t}.${k} must be an integer`);
      out[k] =
        c.type === "secret" && v !== null ? SEALED + Buffer.from(String(v)).toString("base64") : v;
    }
    return out;
  };
  const unique = (t: string, rows: Row[]) => {
    const d = def(t);
    const keys = [
      [primaryKey(schema as DbSchema, t) as string],
      ...(d.indexes ?? []).filter((i) => i.unique).map((i) => i.columns),
    ];
    for (const cols of keys) {
      const seen = new Set<string>();
      for (const r of rows) {
        if (cols.some((c) => r[c] === null)) continue;
        const k = JSON.stringify(cols.map((c) => r[c]));
        if (seen.has(k)) fail("CONFLICT", `${t}: duplicate (${cols.join(", ")})`);
        seen.add(k);
      }
    }
  };
  const unseal = (t: string, r: Row): Row => {
    const out = { ...r };
    for (const [k, c] of Object.entries(def(t).columns))
      if (c.type === "secret" && typeof out[k] === "string")
        out[k] = Buffer.from((out[k] as string).slice(SEALED.length), "base64").toString();
    return out;
  };
  const rowsOf = (t: string) => {
    def(t);
    return tables.get(t) ?? [];
  };
  const apply = (state: Map<string, Row[]>, op: DbOp): number => {
    def(op.table);
    const rows = state.get(op.table) ?? [];
    if (op.op === "insert") {
      const next = [...rows, ...op.rows.map((r) => check(op.table, r))];
      unique(op.table, next);
      state.set(op.table, next);
      return op.rows.length;
    }
    let n = 0;
    const next: Row[] = [];
    for (const r of rows) {
      if (!matches(unseal(op.table, r), op.where)) next.push(r);
      else {
        n++;
        if (op.op === "update") next.push(check(op.table, { ...unseal(op.table, r), ...op.set }));
      }
    }
    unique(op.table, next);
    state.set(op.table, next);
    return n;
  };

  return {
    tables,
    async migrate(next) {
      schema = next;
      for (const t of Object.keys(next.tables)) if (!tables.has(t)) tables.set(t, []);
    },
    async select(t, q) {
      const limit = Math.min(q.limit ?? 50, MAX_LIMIT);
      const found = rowsOf(t)
        .map((r) => unseal(t, r))
        .filter((r) => matches(r, q.where));
      for (const [col, dir] of [...(q.orderBy ?? [])].reverse())
        found.sort((a, b) => {
          const x = a[col] ?? "";
          const y = b[col] ?? "";
          return (x < y ? -1 : x > y ? 1 : 0) * (dir === "desc" ? -1 : 1);
        });
      return found.slice(q.offset ?? 0, (q.offset ?? 0) + limit);
    },
    async count(t, where) {
      return rowsOf(t).filter((r) => matches(unseal(t, r), where)).length;
    },
    // Ops run on a copy that replaces the tables only when every op passed.
    async batch(ops) {
      const copy = new Map(tables);
      const counts = ops.map((op) => apply(copy, op));
      for (const [k, v] of copy) tables.set(k, v);
      return counts;
    },
    async sizeBytes() {
      return JSON.stringify([...tables.values()]).length;
    },
    async drop() {
      tables.clear();
    },
  };
}

export function memoryLog(): DecisionLog & { rows: DecisionRow[]; all: Run[] } {
  const all: Run[] = [];
  const rows: DecisionRow[] = [];
  let seq = 0;
  return {
    all,
    rows,
    async openRun(r) {
      const run = { ...r, id: `run_${randomUUID()}`, startedAt: new Date().toISOString() };
      all.push(run);
      return run;
    },
    async record(r) {
      rows.push({
        ...r,
        id: `dec_${randomUUID()}`,
        seq: ++seq,
        createdAt: new Date().toISOString(),
      });
    },
    async runs(q = {}) {
      return all
        .filter((r) => !q.slug || r.slug === q.slug)
        .slice(-(q.limit ?? 50))
        .reverse();
    },
    async decisions(runId) {
      return rows.filter((r) => r.runId === runId);
    },
    async prune(now) {
      const keep = keepRows(rows, now);
      const gone = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return gone;
    },
  };
}

export function memoryHostStore(): Omit<HostStore, "log" | "ext"> & {
  log: ReturnType<typeof memoryLog>;
  ext(slug: string, db: DbSchema | null): ReturnType<typeof memoryExtStore>;
} {
  const kv = new Map<string, string>();
  const leases = new Map<string, number>();
  const exts = new Map<string, ReturnType<typeof memoryExtStore>>();
  return {
    async get(k) {
      return kv.get(k) ?? null;
    },
    async set(k, v) {
      kv.set(k, v);
    },
    async delete(k) {
      kv.delete(k);
    },
    async keys(prefix) {
      return [...kv.keys()].filter((k) => k.startsWith(prefix));
    },
    async lease(name, ttlMs) {
      const now = Date.now();
      if ((leases.get(name) ?? 0) > now) return false;
      leases.set(name, now + ttlMs);
      return true;
    },
    log: memoryLog(),
    ext(slug, db) {
      const s = exts.get(slug) ?? memoryExtStore(db);
      exts.set(slug, s);
      return s;
    },
  };
}
