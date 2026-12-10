import * as z from "zod";
// db/schema.json: the extension's tables in ext_<slug>. Deplo runs the DDL; nobody writes SQL.
// A secret column is sealed by Deplo with its own key, so a Deplo move can re-seal it.
export const COLUMN_TYPES = ["text", "integer", "boolean", "timestamp", "secret"];
const IDENT = /^[a-z][a-z0-9_]{0,47}$/;
const ident = z
    .string()
    .regex(IDENT, "must match ^[a-z][a-z0-9_]{0,47}$")
    .refine((s) => s !== "or", '"or" is reserved by the query builder');
const MAX_TABLES = 32;
const MAX_COLUMNS = 64;
const column = z.strictObject({
    type: z.enum(COLUMN_TYPES),
    nullable: z.boolean().optional(),
    primaryKey: z.boolean().optional(),
    default: z.union([z.string(), z.number().int(), z.boolean()]).optional(),
});
const table = z.strictObject({
    columns: z.record(ident, column),
    indexes: z
        .array(z.strictObject({ columns: z.array(ident).min(1), unique: z.boolean().optional() }))
        .optional(),
});
const DEFAULT_TYPE = {
    text: "string",
    integer: "number",
    boolean: "boolean",
    timestamp: "string",
    secret: null,
};
export const dbSchema = z
    .strictObject({ tables: z.record(ident, table) })
    .superRefine((db, ctx) => {
    const issue = (message, path) => ctx.addIssue({ code: "custom", message, path });
    const tables = Object.entries(db.tables);
    if (tables.length > MAX_TABLES)
        issue(`at most ${MAX_TABLES} tables`, ["tables"]);
    for (const [name, t] of tables) {
        const cols = Object.entries(t.columns);
        if (cols.length > MAX_COLUMNS)
            issue(`at most ${MAX_COLUMNS} columns`, ["tables", name]);
        const pk = cols.filter(([, c]) => c.primaryKey);
        if (pk.length !== 1)
            issue("needs exactly one primaryKey column", ["tables", name]);
        for (const [cn, c] of cols) {
            const at = ["tables", name, "columns", cn];
            if (c.primaryKey && (c.nullable || c.type === "secret"))
                issue("a primary key is never nullable or secret", at);
            if (c.default === undefined)
                continue;
            if (typeof c.default !== DEFAULT_TYPE[c.type])
                issue(`default does not fit type ${c.type}`, at);
        }
        t.indexes?.forEach((ix, i) => {
            for (const cn of ix.columns) {
                const c = t.columns[cn];
                if (!c)
                    issue(`unknown column "${cn}"`, ["tables", name, "indexes", i]);
                else if (c.type === "secret")
                    issue(`"${cn}" is secret and cannot be indexed`, ["tables", name, "indexes", i]);
            }
        });
    }
});
export function parseDbSchema(json) {
    const r = dbSchema.safeParse(json);
    if (r.success)
        return r.data;
    throw new Error(r.error.issues.map((i) => `${i.path.join(".") || "db"}: ${i.message}`).join("\n"));
}
export const primaryKey = (db, tableName) => Object.entries(db.tables[tableName]?.columns ?? {}).find(([, c]) => c.primaryKey)?.[0];
const indexKey = (ix) => `${ix.unique ? "u" : "i"}:${ix.columns.join(",")}`;
// An update keeps every row: new tables, optional columns and indexes, or a column made optional.
export function diffDbSchema(from, to) {
    const problems = [];
    for (const [name, before] of Object.entries(from.tables)) {
        const after = to.tables[name];
        if (!after) {
            problems.push(`table "${name}" removed`);
            continue;
        }
        for (const [cn, c] of Object.entries(before.columns)) {
            const n = after.columns[cn];
            if (!n)
                problems.push(`column "${name}.${cn}" removed`);
            else if (n.type !== c.type)
                problems.push(`column "${name}.${cn}" changed type`);
            else if (!!n.primaryKey !== !!c.primaryKey)
                problems.push(`column "${name}.${cn}" changed primary key`);
            else if (c.nullable && !n.nullable)
                problems.push(`column "${name}.${cn}" became required`);
        }
        for (const [cn, c] of Object.entries(after.columns))
            if (!before.columns[cn] && !c.nullable && c.default === undefined)
                problems.push(`new column "${name}.${cn}" needs nullable or a default`);
        const kept = new Set((after.indexes ?? []).map(indexKey));
        for (const ix of before.indexes ?? [])
            if (!kept.has(indexKey(ix)))
                problems.push(`index "${name}(${ix.columns.join(", ")})" removed`);
    }
    return problems;
}
