import type { DbColumn, DbSchema } from "./db.js";

export interface DbSchemaDiff {
  /** Every change an update may not make, by name; empty when the update is allowed. */
  errors: string[];
  addedTables: string[];
  addedColumns: { table: string; column: string }[];
  /** Existing columns that become nullable: Deplo drops their NOT NULL. */
  relaxedColumns: { table: string; column: string }[];
  addedIndexes: { table: string; columns: string[] }[];
}

const sameColumn = (a: DbColumn, b: DbColumn) =>
  a.type === b.type && !!a.nullable === !!b.nullable && a.default === b.default;
const relaxed = (a: DbColumn, b: DbColumn) =>
  a.type === b.type && a.default === b.default && !a.nullable && !!b.nullable;

/** What an update from `old` to `next` adds or makes optional; any other change is an error. */
export function diffDbSchema(old: DbSchema | null, next: DbSchema | null): DbSchemaDiff {
  const diff: DbSchemaDiff = {
    errors: [],
    addedTables: [],
    addedColumns: [],
    relaxedColumns: [],
    addedIndexes: [],
  };
  const before = old?.tables ?? {};
  const after = next?.tables ?? {};
  for (const t of Object.keys(before))
    if (!Object.hasOwn(after, t)) diff.errors.push(`table "${t}" is dropped`);
  for (const [t, nt] of Object.entries(after)) {
    const ot = Object.hasOwn(before, t) ? before[t] : undefined;
    if (!ot) {
      diff.addedTables.push(t);
      continue;
    }
    for (const [c, oc] of Object.entries(ot.columns)) {
      const nc = nt.columns[c];
      if (!nc) diff.errors.push(`column "${t}.${c}" is dropped`);
      else if (relaxed(oc, nc)) diff.relaxedColumns.push({ table: t, column: c });
      else if (!sameColumn(oc, nc)) diff.errors.push(`column "${t}.${c}" is changed`);
    }
    for (const [c, nc] of Object.entries(nt.columns)) {
      if (Object.hasOwn(ot.columns, c)) continue;
      if (nc.nullable || nc.default !== undefined) diff.addedColumns.push({ table: t, column: c });
      else diff.errors.push(`new column "${t}.${c}" needs nullable or a default`);
    }
    if (ot.primaryKey.join() !== nt.primaryKey.join())
      diff.errors.push(`the primary key of "${t}" is changed`);
    const key = (cols: string[]) => cols.join();
    const oldIdx = new Set((ot.indexes ?? []).map(key));
    const newIdx = new Set((nt.indexes ?? []).map(key));
    for (const cols of ot.indexes ?? [])
      if (!newIdx.has(key(cols)))
        diff.errors.push(`index (${cols.join(", ")}) on "${t}" is dropped`);
    for (const cols of nt.indexes ?? [])
      if (!oldIdx.has(key(cols))) diff.addedIndexes.push({ table: t, columns: cols });
  }
  return diff;
}
