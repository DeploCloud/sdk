import { describe, expect, test } from "bun:test";
import { postgresHostStore } from "../src/host/postgres.js";
import { sealer } from "../src/host/seal.js";
import type { DbSchema } from "../src/manifest/db.js";
import { pglite } from "./pg.js";

const v1: DbSchema = {
  tables: {
    checks: {
      columns: {
        id: { type: "text", primaryKey: true },
        url: { type: "text" },
        every: { type: "integer", default: 60 },
        on: { type: "boolean", default: true },
        token: { type: "secret", nullable: true },
        at: { type: "timestamp", nullable: true },
      },
      indexes: [{ columns: ["url"], unique: true }],
    },
  },
};

describe("Postgres stores", () => {
  test("ext_<slug>: types, sealing, queries, atomic batches, additive migrations", async () => {
    const sql = pglite();
    const host = await postgresHostStore(sql, sealer("s".repeat(32)));
    const ext = host.ext("up-time", v1);
    await ext.migrate(v1, null);
    await ext.batch([
      {
        op: "insert",
        table: "checks",
        rows: [{ id: "a", url: "https://a.test", token: "t0p", at: "2026-12-01T10:00:00.000Z" }],
      },
      {
        op: "insert",
        table: "checks",
        rows: [{ id: "b", url: "https://b.test", every: 5, on: false }],
      },
    ]);
    expect(await ext.select("checks", { where: { id: "a" } })).toEqual([
      {
        id: "a",
        url: "https://a.test",
        every: 60,
        on: true,
        token: "t0p",
        at: "2026-12-01T10:00:00.000Z",
      },
    ]);
    const raw = await sql.query(`select token from "ext_up_time"."checks" where id = 'a'`);
    expect(String(raw[0]?.token)).toStartWith("v1:");
    expect(
      await ext.count("checks", {
        or: [{ every: { lt: 10 } }, { url: { contains: "A.TEST" } }],
      } as never),
    ).toBe(2);
    expect(await ext.count("checks", { at: null })).toBe(1);
    expect(
      (
        await ext.select("checks", { where: { id: { in: ["a", "b"] } }, orderBy: [["id", "desc"]] })
      ).map((r) => r.id),
    ).toEqual(["b", "a"]);
    await expect(
      ext.batch([
        { op: "update", table: "checks", where: { id: "b" }, set: { every: 1 } },
        { op: "insert", table: "checks", rows: [{ id: "c", url: "https://a.test" }] },
      ]),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await ext.select("checks", { where: { id: "b" } }))[0]?.every).toBe(5);
    await expect(
      ext.batch([{ op: "insert", table: "checks", rows: [{ id: "d", url: 3 as never }] }]),
    ).rejects.toMatchObject({ code: "BAD_INPUT" });
    await expect(ext.count("checks", { token: "x" })).rejects.toMatchObject({ code: "BAD_INPUT" });

    const v2: DbSchema = {
      tables: {
        ...v1.tables,
        checks: {
          ...(v1.tables.checks as DbSchema["tables"][string]),
          columns: { ...v1.tables.checks?.columns, note: { type: "text", nullable: true } },
        },
        events: { columns: { id: { type: "text", primaryKey: true } } },
      },
    };
    await ext.migrate(v2, v1);
    expect((await ext.select("checks", { where: { id: "a" } }))[0]?.note).toBeNull();
    expect(await ext.sizeBytes()).toBeGreaterThan(0);
    await ext.drop();
    expect(await sql.query(`select 1 from pg_namespace where nspname = 'ext_up_time'`)).toEqual([]);
  });

  test("kv, one lease holder at a time, and the log keeps writes and denies", async () => {
    const sql = pglite();
    const a = await postgresHostStore(sql, sealer("k".repeat(32)), "a");
    const b = await postgresHostStore(sql, sealer("k".repeat(32)), "b");
    await a.set("inst:x", "1");
    expect(await b.get("inst:x")).toBe("1");
    expect(await b.keys("inst:")).toEqual(["inst:x"]);
    expect(await a.lease("cron", 60_000)).toBe(true);
    expect(await b.lease("cron", 60_000)).toBe(false);
    expect(await a.lease("cron", 60_000)).toBe(true);

    const run = await a.log.openRun({
      installationId: "exi_1",
      slug: "x",
      teamId: null,
      userId: null,
      trigger: "cron",
      mainAction: "tick",
    });
    const row = {
      runId: run.id,
      teamId: null,
      capability: null,
      userPermission: null,
      reason: null,
      target: null,
    };
    await a.log.record({ ...row, superficial: true, action: "apps.list", decision: "allow" });
    await a.log.record({ ...row, superficial: false, action: "apps.restart", decision: "allow" });
    await sql.query("update extension_decisions set created_at = now() - interval '15 days'");
    expect(await a.log.prune(new Date())).toBe(1);
    expect((await a.log.decisions(run.id)).map((d) => d.action)).toEqual(["apps.restart"]);
    expect((await a.log.runs({ slug: "x" }))[0]?.mainAction).toBe("tick");
  });
});
