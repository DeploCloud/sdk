import type { ColumnType, DbSchema } from "../manifest/db.js";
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

// A timestamp compares as an instant, whatever offset it was written with.
const comparable = (type: ColumnType | undefined, v: Scalar) =>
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
    return (row: Row) =>
      Object.entries(where).every(([c, cond]) => {
        const type = columns[c]?.type;
        const have = comparable(type, row[c] ?? null);
        const ops = cond !== null && typeof cond === "object" ? cond : { eq: cond };
        return Object.entries(ops).every(([op, raw]) => {
          if (raw === undefined) return true;
          const want = comparable(type, raw);
          if (want === null && op === "eq") return have === null;
          if (want === null && op === "ne") return have !== null;
          // As in SQL, nothing else is true of a null.
          return have !== null && want !== null && OPS[op as keyof typeof OPS](have, want);
        });
      });
  }

  select(i: StorageSelectInput): Row[] {
    const order = i.orderBy ?? [];
    const { rows, columns } = this.table(i.table, [
      ...(i.columns ?? []),
      ...order.map((o) => o.column),
    ]);
    const sorted = rows.filter(this.matcher(i.table, i.where)).sort((a, b) => {
      for (const { column, direction } of order) {
        const type = columns[column]?.type;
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

  insert(i: StorageInsertInput): { count: number } {
    const { rows, columns, primaryKey } = this.table(i.table, i.rows.flatMap(Object.keys));
    const now = new Date().toISOString();
    const added = i.rows.map((given) =>
      Object.fromEntries(
        Object.entries(columns).map(([c, { default: value = null, nullable }]) => {
          const v = Object.hasOwn(given, c) ? (given[c] ?? null) : value === "now" ? now : value;
          if (v === null && !nullable)
            throw new DeploError("BAD_INPUT", `Column "${c}" of "${i.table}" needs a value.`);
          return [c, v];
        }),
      ),
    );
    const id = (r: Row) => JSON.stringify(primaryKey.map((c) => r[c]));
    const taken = new Set(rows.map(id));
    for (const r of added) {
      if (taken.has(id(r)))
        throw new DeploError("CONFLICT", `A row of "${i.table}" already has this primary key.`);
      taken.add(id(r));
    }
    rows.push(...added);
    return { count: added.length };
  }

  update(i: StorageUpdateInput): { count: number } {
    const { rows } = this.table(i.table, Object.keys(i.set));
    const found = rows.filter(this.matcher(i.table, i.where));
    for (const r of found) Object.assign(r, i.set);
    return { count: found.length };
  }

  delete(i: StorageDeleteInput): { count: number } {
    const match = this.matcher(i.table, i.where);
    const { rows } = this.table(i.table, []);
    const kept = rows.filter((r) => !match(r));
    this.rows.set(i.table, kept);
    return { count: rows.length - kept.length };
  }
}
