import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../src/host/postgres.js";

type Q = { query(t: string, p?: unknown[]): Promise<{ rows: unknown[] }> };
const wrap = (c: Q, tx: (fn: (s: Sql) => Promise<unknown>) => Promise<unknown>): Sql => ({
  query: async (t, p) => (await c.query(t, p)).rows as Record<string, unknown>[],
  transaction: (fn) => tx(fn as (s: Sql) => Promise<unknown>) as never,
});

// Postgres in-process for the store tests.
export function pglite(): Sql & { pg: PGlite } {
  const pg = new PGlite();
  const self = wrap(pg, (fn) => pg.transaction((tx) => fn(wrap(tx, (f) => f(self)))));
  return Object.assign(self, { pg });
}
