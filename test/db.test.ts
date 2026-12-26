import { describe, expect, test } from "bun:test";
import {
  type DbSchema,
  diffDbSchema,
  parseDbSchema,
  storageInputs,
} from "../src/manifest/index.js";

const v1: DbSchema = {
  tables: {
    notes: {
      columns: { id: { type: "text" }, body: { type: "text", nullable: true } },
      primaryKey: ["id"],
      indexes: [["body"]],
    },
  },
};
const clone = (): DbSchema => structuredClone(v1);

describe("db/schema.json", () => {
  test("accepts every column type with a default of its own type", () => {
    const r = parseDbSchema({
      tables: {
        t: {
          columns: {
            a: { type: "text", default: "x" },
            b: { type: "integer", default: -2147483647 },
            c: { type: "bigint", default: 9007199254740991 },
            d: { type: "boolean", default: true },
            e: { type: "real", default: 0.5 },
            f: { type: "timestamptz", default: "now" },
            g: { type: "timestamptz", default: "2026-12-19T10:00:00Z" },
          },
          primaryKey: ["a"],
        },
      },
    });
    expect(r).toMatchObject({ ok: true });
  });

  test("refuses an integer default past int4 and a timestamp that is not ISO 8601", () => {
    for (const column of [
      { type: "integer", default: 2147483648 },
      { type: "timestamptz", default: "yesterday" },
      { type: "bigint", default: "1" },
    ]) {
      const r = parseDbSchema({ tables: { t: { columns: { id: column }, primaryKey: ["id"] } } });
      expect(r.ok).toBe(false);
    }
  });

  test("refuses a key or an index Postgres could not make", () => {
    const names = Array.from({ length: 33 }, (_, i) => `c${i}`);
    const columns = Object.fromEntries(names.map((n) => [n, { type: "text" }]));
    for (const t of [
      { columns, primaryKey: names },
      { columns, primaryKey: ["c0"], indexes: [names] },
    ])
      expect(parseDbSchema({ tables: { t } }).ok).toBe(false);
  });
});

describe("diffDbSchema", () => {
  test("a first install adds every table", () => {
    expect(diffDbSchema(null, v1)).toEqual({
      errors: [],
      addedTables: ["notes"],
      addedColumns: [],
      relaxedColumns: [],
      addedIndexes: [],
    });
  });

  test("a table may be called constructor", () => {
    const table = { columns: { id: { type: "text" as const } }, primaryKey: ["id"] };
    const next: DbSchema = { tables: { ...clone().tables, constructor: table } };
    expect(parseDbSchema(next).ok).toBe(true);
    expect(diffDbSchema(v1, next)).toMatchObject({ errors: [], addedTables: ["constructor"] });
    expect(diffDbSchema(next, next).errors).toEqual([]);
  });

  test("new tables, nullable or defaulted columns and indexes are allowed", () => {
    const next = clone();
    next.tables.tags = { columns: { id: { type: "text" } }, primaryKey: ["id"] };
    const notes = next.tables.notes as DbSchema["tables"][string];
    notes.columns.pinned = { type: "boolean", default: false };
    notes.columns.title = { type: "text", nullable: true };
    notes.indexes = [["body"], ["pinned", "id"]];
    expect(diffDbSchema(v1, next)).toEqual({
      errors: [],
      addedTables: ["tags"],
      addedColumns: [
        { table: "notes", column: "pinned" },
        { table: "notes", column: "title" },
      ],
      relaxedColumns: [],
      addedIndexes: [{ table: "notes", columns: ["pinned", "id"] }],
    });
  });

  test("an explicit nullable false is the same column as none", () => {
    const next = clone();
    (next.tables.notes as DbSchema["tables"][string]).columns.id = {
      type: "text",
      nullable: false,
    };
    expect(diffDbSchema(v1, next).errors).toEqual([]);
  });

  test("a column that becomes nullable is relaxed, not changed", () => {
    const old = clone();
    (old.tables.notes as DbSchema["tables"][string]).columns.body = { type: "text" };
    const diff = diffDbSchema(old, v1);
    expect(diff.errors).toEqual([]);
    expect(diff.relaxedColumns).toEqual([{ table: "notes", column: "body" }]);
    expect(diffDbSchema(v1, old).errors).toEqual(['column "notes.body" is changed']);
  });

  test("anything dropped, renamed or changed is an error, by name", () => {
    const next: DbSchema = {
      tables: {
        notes: {
          columns: { id: { type: "integer" }, text: { type: "text" } },
          primaryKey: ["id", "text"],
        },
      },
    };
    expect(diffDbSchema(v1, next).errors).toEqual([
      'column "notes.id" is changed',
      'column "notes.body" is dropped',
      'new column "notes.text" needs nullable or a default',
      'the primary key of "notes" is changed',
      'index (body) on "notes" is dropped',
    ]);
    expect(diffDbSchema(v1, null).errors).toEqual(['table "notes" is dropped']);
  });
});

describe("storage inputs", () => {
  test("select takes equality, comparison and null filters", () => {
    const r = storageInputs["storage.select"].safeParse({
      table: "notes",
      where: { id: "a", score: { gte: 1, lt: 5 }, body: null },
      orderBy: [{ column: "id", direction: "desc" }],
      limit: 10,
      offset: 0,
    });
    expect(r.success).toBe(true);
  });

  test("update and delete need a condition, and values are scalars", () => {
    const { "storage.update": update, "storage.delete": del } = storageInputs;
    expect(update.safeParse({ table: "notes", where: {}, set: { a: 1 } }).success).toBe(false);
    expect(del.safeParse({ table: "notes", where: {} }).success).toBe(false);
    expect(del.safeParse({ table: "notes", where: { a: { ilike: "%" } } }).success).toBe(false);
    const insert = storageInputs["storage.insert"];
    expect(insert.safeParse({ table: "notes", rows: [{ a: { nested: 1 } }] }).success).toBe(false);
    expect(insert.safeParse({ table: "Notes", rows: [{ a: 1 }] }).success).toBe(false);
  });

  test("write takes any JSON value", () => {
    const write = storageInputs["storage.write"];
    expect(write.safeParse({ key: "k", value: { a: [1, null, "x"] } }).success).toBe(true);
    expect(write.safeParse({ key: "", value: 1 }).success).toBe(false);
  });
});
