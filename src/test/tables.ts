import type { ColumnType, DbColumn, DbSchema } from "../manifest/db.js";
import {
  STORAGE_LIMITS,
  type StorageDeleteInput,
  type StorageInsertInput,
  type StorageSelectInput,
  type StorageUpdateInput,
} from "../manifest/storage.js";
import { DeploError } from "../ui/index.js";

export type Scalar = string | number | boolean | null;
export type Row = Record<string, Scalar>;
type Where = NonNullable<StorageSelectInput["where"]>;

const whole = (v: Scalar, max: number) => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= max ? n : undefined;
};

/** The value Postgres would keep in a column of each type; undefined for one it refuses. */
const CASTS: Record<ColumnType, (v: Exclude<Scalar, null>) => Scalar | undefined> = {
  text: String,
  integer: (v) => whole(v, 2 ** 31 - 1),
  bigint: (v) => whole(v, 2 ** 63),
  boolean: (v) => ({ true: true, false: false })[String(v)],
  real: (v) => {
    const n = typeof v === "string" && v.trim() ? Number(v) : v;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
  },
  // shortcut: to the millisecond, where Postgres keeps microseconds; when a worker needs them.
  timestamptz: (v) => {
    const at = typeof v === "string" ? new Date(v) : undefined;
    if (!at || Number.isNaN(at.getTime())) return undefined;
    return at.toISOString().replace(/\.?0*Z$/, "+00:00");
  },
};

function cast(type: ColumnType, v: Scalar): Scalar {
  const kept = v === null ? null : CASTS[type](v);
  if (kept === undefined)
    throw new DeploError("BAD_INPUT", `invalid input syntax for type ${type}: "${v}"`);
  return kept;
}

// A timestamp compares as an instant, whatever offset it was written with.
const comparable = (type: ColumnType, v: Scalar) =>
  type === "timestamptz" && typeof v === "string" ? Date.parse(v) : v;

/** An SQL LIKE pattern as a RegExp, without case. */
const likeness = (pattern: string) =>
  new RegExp(
    `^${pattern.replace(/\\([\s\S])|[%_]|[$()*+.?[\\\]^{|}/]/gu, (m, escaped?: string) =>
      m === "%" ? ".*" : m === "_" ? "." : literal(escaped ?? m),
    )}$`,
    "isu",
  );
const literal = (c: string) => c.replace(/[$()*+.?[\\\]^{|}/]/, "\\$&");

const OPS = {
  eq: (a, b) => a === b,
  ne: (a, b) => a !== b,
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  like: (a, b) => likeness(String(b)).test(String(a)),
} satisfies Record<string, (a: NonNullable<Scalar>, b: NonNullable<Scalar>) => boolean>;

/** The tables of db/schema.json in memory, answering the storage calls as Deplo's Postgres does. */
export class Tables {
  private rows = new Map<string, Row[]>();
  constructor(private schema: DbSchema | undefined) {}

  private table(name: string, columns: string[]) {
    const table =
      this.schema && Object.hasOwn(this.schema.tables, name) && this.schema.tables[name];
    if (!table) throw new DeploError("BAD_INPUT", `No table "${name}" in db/schema.json.`);
    const unknown = columns.find((c) => !Object.hasOwn(table.columns, c));
    if (unknown) throw new DeploError("BAD_INPUT", `No column "${unknown}" in table "${name}".`);
    const rows = this.rows.get(name) ?? [];
    this.rows.set(name, rows);
    return { ...table, rows };
  }

  private matcher(name: string, where: Where = {}) {
    const { columns } = this.table(name, Object.keys(where));
    for (const [c, cond] of Object.entries(where))
      if (cond !== null && typeof cond === "object" && cond.like !== undefined)
        if (columns[c]?.type !== "text")
          throw new DeploError("BAD_INPUT", `Column "${c}" of "${name}" is not text.`);
    const tests = Object.entries(where).flatMap(([c, cond]) => {
      const { type } = columns[c] as DbColumn;
      const ops = cond !== null && typeof cond === "object" ? cond : { eq: cond };
      return Object.entries(ops).flatMap(([op, raw]) => {
        if (raw === undefined) return [];
        const want = op === "like" ? raw : comparable(type, cast(type, raw));
        return (row: Row) => {
          const have = comparable(type, row[c] ?? null);
          if (want === null && op === "eq") return have === null;
          if (want === null && op === "ne") return have !== null;
          // As in SQL, nothing else is true of a null.
          return have !== null && want !== null && OPS[op as keyof typeof OPS](have, want);
        };
      });
    });
    return (row: Row) => tests.every((passes) => passes(row));
  }

  select(i: StorageSelectInput): Row[] {
    const order = i.orderBy ?? [];
    const { rows, columns } = this.table(i.table, [
      ...(i.columns ?? []),
      ...order.map((o) => o.column),
    ]);
    const sorted = rows.filter(this.matcher(i.table, i.where)).sort((a, b) => {
      for (const { column, direction } of order) {
        const { type } = columns[column] as DbColumn;
        const [x, y] = [comparable(type, a[column] ?? null), comparable(type, b[column] ?? null)];
        if (x === y) continue;
        // Postgres sorts a null after every value.
        const after = x === null || (y !== null && x > y);
        return after === (direction !== "desc") ? 1 : -1;
      }
      return 0;
    });
    const from = i.offset ?? 0;
    return sorted
      .slice(from, from + (i.limit ?? STORAGE_LIMITS.selectLimit))
      .map((r) =>
        i.columns ? Object.fromEntries(i.columns.map((c) => [c, r[c] ?? null])) : { ...r },
      );
  }

  /** `given` as the columns of `table` keep it. */
  private kept(name: string, given: Row): Row {
    const { columns } = this.table(name, Object.keys(given));
    return Object.fromEntries(
      Object.entries(given).map(([c, v]) => {
        const { type, nullable } = columns[c] as DbColumn;
        if (v === null && !nullable)
          throw new DeploError("BAD_INPUT", `Column "${c}" of "${name}" needs a value.`);
        return [c, cast(type, v)];
      }),
    );
  }

  /** Refuses two of these rows on one primary key. */
  private distinct(name: string, rows: Row[]) {
    const { primaryKey } = this.table(name, []);
    if (new Set(rows.map((r) => JSON.stringify(primaryKey.map((c) => r[c])))).size < rows.length)
      throw new DeploError("CONFLICT", `A row of "${name}" already has this primary key.`);
  }

  insert(i: StorageInsertInput): { count: number } {
    const { rows, columns } = this.table(i.table, i.rows.flatMap(Object.keys));
    const now = new Date().toISOString();
    const added = i.rows.map((given) =>
      this.kept(
        i.table,
        Object.fromEntries(
          Object.entries(columns).map(([c, { type, default: value = null }]) => [
            c,
            Object.hasOwn(given, c)
              ? (given[c] ?? null)
              : type === "timestamptz" && value === "now"
                ? now
                : value,
          ]),
        ),
      ),
    );
    this.distinct(i.table, [...rows, ...added]);
    rows.push(...added);
    return { count: added.length };
  }

  update(i: StorageUpdateInput): { count: number } {
    const { rows } = this.table(i.table, []);
    const set = this.kept(i.table, i.set);
    const match = this.matcher(i.table, i.where);
    const next = rows.map((r) => (match(r) ? { ...r, ...set } : r));
    this.distinct(i.table, next);
    this.rows.set(i.table, next);
    return { count: next.filter((r, at) => r !== rows[at]).length };
  }

  delete(i: StorageDeleteInput): { count: number } {
    const match = this.matcher(i.table, i.where);
    const { rows } = this.table(i.table, []);
    const kept = rows.filter((r) => !match(r));
    this.rows.set(i.table, kept);
    return { count: rows.length - kept.length };
  }
}
