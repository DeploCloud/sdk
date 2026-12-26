import * as z from "zod";

/** The limits of db/schema.json in v1: starting numbers, revisited with real data. */
export const DB_LIMITS = { tables: 32, columns: 64, indexes: 8 } as const;
// What Postgres takes in one key or index.
const KEY_COLUMNS = 32;

export const DB_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** Deplo puts its own key-value table, behind storage.read and storage.write, in every schema. */
export const RESERVED_TABLES = ["kv"] as const;
// Postgres system columns: a table cannot declare them.
export const RESERVED_COLUMNS = ["tableoid", "xmin", "cmin", "xmax", "cmax", "ctid"] as const;
// No json or jsonb: Deplo forbids JSONB columns.
export const COLUMN_TYPES = [
  "text",
  "integer",
  "bigint",
  "boolean",
  "real",
  "timestamptz",
] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

const INT32 = 2 ** 31;
// Checked in superRefine, not on the record key, so the message names the bad key.
const badName = (n: string) => !DB_NAME.test(n) && `"${n}" must match ^[a-z][a-z0-9_]{0,62}$`;

const fits: Record<ColumnType, (v: unknown) => boolean> = {
  text: (v) => typeof v === "string",
  integer: (v) => Number.isInteger(v) && Math.abs(v as number) <= INT32 - 1,
  bigint: (v) => Number.isSafeInteger(v),
  boolean: (v) => typeof v === "boolean",
  real: (v) => typeof v === "number" && Number.isFinite(v),
  timestamptz: (v) => v === "now" || z.iso.datetime({ offset: true }).safeParse(v).success,
};

const column = z
  .strictObject({
    type: z.enum(COLUMN_TYPES),
    nullable: z.boolean().optional(),
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  })
  .refine((c) => c.default === undefined || fits[c.type](c.default), {
    message: 'default is not a literal of the column type ("now" or ISO 8601 for timestamptz)',
    path: ["default"],
  });

const table = z
  .strictObject({
    columns: z.record(z.string(), column),
    primaryKey: z.array(z.string()).min(1).max(KEY_COLUMNS),
    indexes: z.array(z.array(z.string()).min(1).max(KEY_COLUMNS)).max(DB_LIMITS.indexes).optional(),
  })
  .superRefine((t, ctx) => {
    const issue = (message: string, path: PropertyKey[]) =>
      ctx.addIssue({ code: "custom", message, path });
    const cols = Object.keys(t.columns);
    const count = cols.length;
    for (const c of cols) {
      const bad = badName(c);
      if (bad) issue(bad, ["columns", c]);
      if ((RESERVED_COLUMNS as readonly string[]).includes(c))
        issue(`"${c}" is a Postgres system column`, ["columns", c]);
    }
    if (count === 0) issue("needs at least one column", ["columns"]);
    if (count > DB_LIMITS.columns) issue(`at most ${DB_LIMITS.columns} columns`, ["columns"]);
    const known = (cols: string[], path: PropertyKey[]) => {
      cols.forEach((c, i) => {
        if (!Object.hasOwn(t.columns, c)) issue(`"${c}" is not a column`, [...path, i]);
        if (cols.indexOf(c) !== i) issue(`"${c}" is listed twice`, [...path, i]);
      });
    };
    known(t.primaryKey, ["primaryKey"]);
    for (const c of t.primaryKey)
      if (t.columns[c]?.nullable)
        issue(`primary key column "${c}" cannot be nullable`, ["primaryKey"]);
    const seen = new Set<string>();
    t.indexes?.forEach((cols, i) => {
      known(cols, ["indexes", i]);
      if (seen.has(cols.join())) issue("the same index is declared twice", ["indexes", i]);
      seen.add(cols.join());
    });
  });

/** The strict schema of db/schema.json: the tables an extension keeps in its own Postgres schema. */
export const dbSchemaSchema = z
  .strictObject({ tables: z.record(z.string(), table) })
  .superRefine((s, ctx) => {
    const names = Object.keys(s.tables);
    if (names.length > DB_LIMITS.tables)
      ctx.addIssue({
        code: "custom",
        message: `at most ${DB_LIMITS.tables} tables`,
        path: ["tables"],
      });
    for (const n of names) {
      const bad = badName(n);
      if (bad) ctx.addIssue({ code: "custom", message: bad, path: ["tables", n] });
      if ((RESERVED_TABLES as readonly string[]).includes(n))
        ctx.addIssue({
          code: "custom",
          message: `"${n}" is reserved for Deplo`,
          path: ["tables", n],
        });
    }
  });

export type DbSchema = z.output<typeof dbSchemaSchema>;
export type DbTable = DbSchema["tables"][string];
export type DbColumn = DbTable["columns"][string];

export type DbParseResult = { ok: true; schema: DbSchema } | { ok: false; errors: string[] };

/** Validates a parsed db/schema.json; every problem comes back as "path: message". */
export function parseDbSchema(json: unknown): DbParseResult {
  const r = dbSchemaSchema.safeParse(json);
  if (r.success) return { ok: true, schema: r.data };
  return {
    ok: false,
    errors: r.error.issues.map((i) => `${i.path.join(".") || "schema"}: ${i.message}`),
  };
}
