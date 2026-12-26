import * as z from "zod";
import { DB_NAME } from "./db.js";

// The inputs of the storage calls a worker makes through __deplo.call. Names are checked
// against the declared db/schema.json by Deplo; these schemas check the shape.

/** Every storage call, and the permission it needs: no permission beyond the two in the catalog. */
export const STORAGE_CALLS = {
  "storage.read": "storage.read",
  "storage.select": "storage.read",
  "storage.write": "storage.write",
  "storage.insert": "storage.write",
  "storage.update": "storage.write",
  "storage.delete": "storage.write",
} as const;
export type StorageCall = keyof typeof STORAGE_CALLS;

/** `answerMb` is of one `storage.select`, `runMb` of everything one run reads. */
export const STORAGE_LIMITS = {
  keyLength: 200,
  rows: 100,
  selectLimit: 1000,
  answerMb: 8,
  runMb: 64,
} as const;

const name = z.string().regex(DB_NAME, "must be a table or column name");
// A timestamptz travels as an ISO 8601 string.
const scalar = z.union([z.string(), z.number().refine(Number.isFinite), z.boolean(), z.null()]);
const comparison = z
  .strictObject({
    eq: scalar.optional(),
    ne: scalar.optional(),
    lt: scalar.optional(),
    lte: scalar.optional(),
    gt: scalar.optional(),
    gte: scalar.optional(),
    /** A text column only, without case: % is any text, _ one character, \ escapes either. */
    like: z
      .string()
      .regex(/^(?:[^\\]|\\[\s\S])*$/, "must not end with a lone \\")
      .optional(),
  })
  .refine((c) => Object.keys(c).length > 0, "needs at least one of eq, ne, lt, lte, gt, gte, like");
/** Every condition must hold; a bare value means eq, null means IS NULL. */
const where = z.record(name, z.union([scalar, comparison]));
const nonEmptyWhere = where.refine(
  (w) => Object.keys(w).length > 0,
  "needs at least one condition",
);
const row = z.record(name, scalar).refine((r) => Object.keys(r).length > 0, "needs a column");
const key = z.string().min(1).max(STORAGE_LIMITS.keyLength);

export const storageInputs = {
  /** Resolves the value, or null when the key was never written. */
  "storage.read": z.strictObject({ key }),
  /** Any JSON value; Deplo stores it as opaque text in the kv table. */
  "storage.write": z.strictObject({ key, value: z.json() }),
  "storage.select": z.strictObject({
    table: name,
    columns: z.array(name).min(1).optional(),
    where: where.optional(),
    orderBy: z
      .array(z.strictObject({ column: name, direction: z.enum(["asc", "desc"]).optional() }))
      .optional(),
    limit: z.number().int().min(1).max(STORAGE_LIMITS.selectLimit).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  /** A primary key that already exists fails the whole call with CONFLICT. */
  "storage.insert": z.strictObject({
    table: name,
    rows: z.array(row).min(1).max(STORAGE_LIMITS.rows),
  }),
  "storage.update": z.strictObject({ table: name, where: nonEmptyWhere, set: row }),
  "storage.delete": z.strictObject({ table: name, where: nonEmptyWhere }),
} as const satisfies Record<StorageCall, z.ZodType>;

export type StorageInput<C extends StorageCall> = z.input<(typeof storageInputs)[C]>;
export type StorageReadInput = StorageInput<"storage.read">;
export type StorageWriteInput = StorageInput<"storage.write">;
export type StorageSelectInput = StorageInput<"storage.select">;
export type StorageInsertInput = StorageInput<"storage.insert">;
export type StorageUpdateInput = StorageInput<"storage.update">;
export type StorageDeleteInput = StorageInput<"storage.delete">;
