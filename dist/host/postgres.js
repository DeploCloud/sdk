import { createHash, randomUUID } from "node:crypto";
import { primaryKey, schemaName } from "../manifest/index.js";
import { DeploError } from "../v1/errors.js";
import { LOG_MAX_ROWS, SUPERFICIAL_DAYS } from "./log-policy.js";
import { MAX_LIMIT } from "./memory.js";
const q = (id) => `"${id.replaceAll('"', '""')}"`;
const PG_TYPE = {
    text: "text",
    secret: "text",
    integer: "bigint",
    boolean: "boolean",
    timestamp: "timestamptz",
};
const JS_TYPE = {
    text: "string",
    secret: "string",
    timestamp: "string",
    integer: "number",
    boolean: "boolean",
};
const fail = (code, m) => {
    throw new DeploError(code, m);
};
function pgError(e) {
    const code = e.code ?? e.errno;
    const msg = e.message;
    if (code === "23505")
        throw new DeploError("CONFLICT", `duplicate: ${msg}`);
    if (code === "23502")
        throw new DeploError("BAD_INPUT", `a required column is missing: ${msg}`);
    throw e;
}
const indexName = (t, ix) => `${t}_${createHash("sha256")
    .update(`${ix.unique ? "u" : "i"}:${ix.columns.join(",")}`)
    .digest("hex")
    .slice(0, 12)}`;
function literal(v) {
    return typeof v === "string" ? `'${v.replaceAll("'", "''")}'` : String(v);
}
function columnDdl(name, c) {
    const def = c.default !== undefined ? ` default ${literal(c.default)}` : "";
    return `${q(name)} ${PG_TYPE[c.type]}${c.nullable || c.primaryKey ? "" : " not null"}${def}`;
}
// ext_<slug> in Postgres: the DDL comes from db/schema.json, and an update only ever adds.
export function postgresExtStore(sql, slug, initial, sealer) {
    const schema = schemaName(slug);
    let db = initial;
    const def = (t) => db?.tables[t] ?? fail("NOT_FOUND", `no table "${t}"`);
    const at = (t) => `${q(schema)}.${q(t)}`;
    const value = (t, k, v, partial) => {
        const c = def(t).columns[k] ?? fail("BAD_INPUT", `${t}: no column "${k}"`);
        if (v === undefined)
            return partial ? undefined : null;
        if (v === null)
            return null;
        if (typeof v !== JS_TYPE[c.type])
            fail("BAD_INPUT", `${t}.${k} must be a ${c.type}`);
        if (c.type === "integer" && !Number.isInteger(v))
            fail("BAD_INPUT", `${t}.${k} must be an integer`);
        if (c.type === "timestamp" && Number.isNaN(Date.parse(v)))
            fail("BAD_INPUT", `${t}.${k} must be a timestamp`);
        return c.type === "secret" ? sealer.seal(v) : v;
    };
    const out = (t, r) => {
        const row = {};
        for (const [k, c] of Object.entries(def(t).columns)) {
            const v = r[k];
            if (v === null || v === undefined)
                row[k] = null;
            else if (c.type === "integer")
                row[k] = Number(v);
            else if (c.type === "timestamp")
                row[k] = new Date(v).toISOString();
            else if (c.type === "secret")
                row[k] = sealer.open(v);
            else
                row[k] = v;
        }
        return row;
    };
    function where(t, w, params) {
        if (!w)
            return "true";
        const parts = [];
        const p = (v) => {
            params.push(v);
            return `$${params.length}`;
        };
        for (const [k, cond] of Object.entries(w)) {
            if (k === "or") {
                const alts = cond.map((x) => `(${where(t, x, params)})`);
                parts.push(alts.length ? `(${alts.join(" or ")})` : "false");
                continue;
            }
            const c = def(t).columns[k] ?? fail("BAD_INPUT", `${t}: no column "${k}"`);
            if (c.type === "secret")
                fail("BAD_INPUT", `${t}.${k} is secret and cannot be searched`);
            const col = q(k);
            const cast = c.type === "timestamp" ? "::timestamptz" : "";
            if (cond === null)
                parts.push(`${col} is null`);
            else if (typeof cond !== "object")
                parts.push(`${col} = ${p(cond)}${cast}`);
            else {
                const o = cond;
                if ("ne" in o)
                    parts.push(o.ne === null ? `${col} is not null` : `${col} is distinct from ${p(o.ne)}${cast}`);
                if (o.in) {
                    const vals = o.in.filter((v) => v !== null);
                    const alts = vals.length ? [`${col} = any(${p(vals)}::${PG_TYPE[c.type]}[])`] : [];
                    if (o.in.includes(null))
                        alts.push(`${col} is null`);
                    parts.push(alts.length ? `(${alts.join(" or ")})` : "false");
                }
                for (const [op, sym] of [
                    ["gt", ">"],
                    ["gte", ">="],
                    ["lt", "<"],
                    ["lte", "<="],
                ])
                    if (o[op] !== undefined)
                        parts.push(`${col} ${sym} ${p(o[op])}${cast}`);
                if (o.contains !== undefined)
                    parts.push(`strpos(lower(${col}::text), lower(${p(o.contains)})) > 0`);
            }
        }
        return parts.length ? parts.join(" and ") : "true";
    }
    async function run(tx, op) {
        const params = [];
        const p = (v) => {
            params.push(v);
            return `$${params.length}`;
        };
        if (op.op === "insert") {
            if (!op.rows.length)
                return 0;
            const cols = Object.keys(def(op.table).columns);
            for (const r of op.rows)
                for (const k of Object.keys(r))
                    value(op.table, k, undefined, true);
            const values = op.rows.map((r) => `(${cols.map((k) => (r[k] === undefined ? "default" : p(value(op.table, k, r[k], false)))).join(", ")})`);
            await tx.query(`insert into ${at(op.table)} (${cols.map(q).join(", ")}) values ${values.join(", ")}`, params);
            return op.rows.length;
        }
        if (op.op === "update") {
            const set = Object.entries(op.set).filter(([, v]) => v !== undefined);
            if (!set.length)
                return 0;
            const assign = set.map(([k, v]) => `${q(k)} = ${p(value(op.table, k, v, true))}`).join(", ");
            const rows = await tx.query(`with t as (update ${at(op.table)} set ${assign} where ${where(op.table, op.where, params)} returning 1) select count(*)::int as n from t`, params);
            return Number(rows[0]?.n ?? 0);
        }
        const rows = await tx.query(`with t as (delete from ${at(op.table)} where ${where(op.table, op.where, params)} returning 1) select count(*)::int as n from t`, params);
        return Number(rows[0]?.n ?? 0);
    }
    return {
        async migrate(next, prev) {
            await sql.transaction(async (tx) => {
                await tx.query(`create schema if not exists ${q(schema)}`);
                for (const [t, d] of Object.entries(next.tables)) {
                    const before = prev?.tables[t];
                    if (!before) {
                        const cols = Object.entries(d.columns).map(([k, c]) => columnDdl(k, c));
                        cols.push(`primary key (${q(primaryKey(next, t))})`);
                        await tx.query(`create table if not exists ${at(t)} (${cols.join(", ")})`);
                    }
                    else
                        for (const [k, c] of Object.entries(d.columns)) {
                            if (!before.columns[k])
                                await tx.query(`alter table ${at(t)} add column if not exists ${columnDdl(k, c)}`);
                            else if (c.nullable && !before.columns[k]?.nullable)
                                await tx.query(`alter table ${at(t)} alter column ${q(k)} drop not null`);
                        }
                    for (const ix of d.indexes ?? [])
                        await tx.query(`create ${ix.unique ? "unique " : ""}index if not exists ${q(indexName(t, ix))} on ${at(t)} (${ix.columns.map(q).join(", ")})`);
                }
            });
            db = next;
        },
        async select(t, s) {
            def(t);
            const params = [];
            const order = (s.orderBy ?? []).map(([c, dir]) => {
                if (!def(t).columns[c])
                    fail("BAD_INPUT", `${t}: no column "${c}"`);
                return `${q(c)} ${dir === "desc" ? "desc" : "asc"}`;
            });
            const limit = Math.min(s.limit ?? 50, MAX_LIMIT);
            const rows = await sql.query(`select * from ${at(t)} where ${where(t, s.where, params)}${order.length ? ` order by ${order.join(", ")}` : ""} limit ${limit} offset ${Math.max(0, Math.floor(s.offset ?? 0))}`, params);
            return rows.map((r) => out(t, r));
        },
        async count(t, w) {
            def(t);
            const params = [];
            const rows = await sql.query(`select count(*)::int as n from ${at(t)} where ${where(t, w, params)}`, params);
            return Number(rows[0]?.n ?? 0);
        },
        async batch(ops) {
            try {
                return await sql.transaction(async (tx) => {
                    const counts = [];
                    for (const op of ops)
                        counts.push(await run(tx, op));
                    return counts;
                });
            }
            catch (e) {
                if (e instanceof DeploError)
                    throw e;
                return pgError(e);
            }
        },
        async sizeBytes() {
            const rows = await sql.query(`select coalesce(sum(pg_total_relation_size(c.oid)), 0)::float8 as n from pg_class c
         join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'r'`, [schema]);
            return Number(rows[0]?.n ?? 0);
        },
        async drop() {
            await sql.query(`drop schema if exists ${q(schema)} cascade`);
        },
    };
}
// The host's own tables, beside Deplo's: in the core they are migrations, here one idempotent DDL.
export const HOST_DDL = `
create table if not exists extension_kv (key text primary key, value text not null);
create table if not exists extension_leases (name text primary key, holder text not null, until timestamptz not null);
create table if not exists extension_runs (
  id text primary key, installation_id text not null, slug text not null, team_id text, user_id text,
  trigger text not null, main_action text not null, started_at timestamptz not null default now());
create table if not exists extension_decisions (
  id text primary key, seq bigserial, created_at timestamptz not null default now(),
  run_id text not null, team_id text, superficial boolean not null, action text not null,
  capability text, user_permission text, decision text not null, reason text, target text);
create index if not exists extension_decisions_run on extension_decisions (run_id);
create index if not exists extension_decisions_prune on extension_decisions (superficial, created_at);
create index if not exists extension_runs_slug on extension_runs (slug, started_at);`;
const iso = (v) => v === null || v === undefined ? null : new Date(v).toISOString();
function postgresLog(sql) {
    return {
        async openRun(r) {
            const run = { ...r, id: `run_${randomUUID()}`, startedAt: new Date().toISOString() };
            await sql.query("insert into extension_runs (id, installation_id, slug, team_id, user_id, trigger, main_action, started_at) values ($1,$2,$3,$4,$5,$6,$7,$8)", [
                run.id,
                run.installationId,
                run.slug,
                run.teamId,
                run.userId,
                run.trigger,
                run.mainAction,
                run.startedAt,
            ]);
            return run;
        },
        async record(d) {
            await sql.query("insert into extension_decisions (id, run_id, team_id, superficial, action, capability, user_permission, decision, reason, target) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [
                `dec_${randomUUID()}`,
                d.runId,
                d.teamId,
                d.superficial,
                d.action,
                d.capability,
                d.userPermission,
                d.decision,
                d.reason,
                d.target,
            ]);
        },
        async runs(f = {}) {
            const rows = await sql.query(`select * from extension_runs where ($1::text is null or slug = $1) order by started_at desc limit ${Math.min(f.limit ?? 50, 500)}`, [f.slug ?? null]);
            return rows.map((r) => ({
                id: r.id,
                installationId: r.installation_id,
                slug: r.slug,
                teamId: r.team_id ?? null,
                userId: r.user_id ?? null,
                trigger: r.trigger,
                mainAction: r.main_action,
                startedAt: iso(r.started_at),
            }));
        },
        async decisions(runId) {
            const rows = await sql.query("select * from extension_decisions where run_id = $1 order by seq", [runId]);
            return rows.map((r) => ({
                id: r.id,
                seq: Number(r.seq),
                createdAt: iso(r.created_at),
                runId: r.run_id,
                teamId: r.team_id ?? null,
                superficial: r.superficial,
                action: r.action,
                capability: r.capability ?? null,
                userPermission: r.user_permission ?? null,
                decision: r.decision,
                reason: r.reason ?? null,
                target: r.target ?? null,
            }));
        },
        // Same policy as keepRows: old superficial rows, then the oldest superficial ones past the cap.
        async prune(now) {
            const cutoff = new Date(now.getTime() - SUPERFICIAL_DAYS * 86_400_000).toISOString();
            const a = await sql.query("with t as (delete from extension_decisions where superficial and created_at < $1 returning 1) select count(*)::int as n from t", [cutoff]);
            const b = await sql.query(`with over as (select greatest(count(*) - ${LOG_MAX_ROWS}, 0) as n from extension_decisions),
         t as (delete from extension_decisions where id in (select id from extension_decisions where superficial order by seq limit (select n from over)) returning 1)
         select count(*)::int as n from t`);
            return Number(a[0]?.n ?? 0) + Number(b[0]?.n ?? 0);
        },
    };
}
// holder names this panel: a lease is one panel's until it runs out, then anyone's.
export async function postgresHostStore(sql, sealer, holder = `panel_${randomUUID()}`) {
    for (const stmt of HOST_DDL.split(";").filter((s) => s.trim()))
        await sql.query(stmt);
    const exts = new Map();
    return {
        async get(k) {
            return ((await sql.query("select value from extension_kv where key = $1", [k]))[0]
                ?.value ?? null);
        },
        async set(k, v) {
            await sql.query("insert into extension_kv (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [k, v]);
        },
        async delete(k) {
            await sql.query("delete from extension_kv where key = $1", [k]);
        },
        async keys(prefix) {
            const rows = await sql.query("select key from extension_kv where starts_with(key, $1) order by key", [prefix]);
            return rows.map((r) => r.key);
        },
        async lease(name, ttlMs) {
            const rows = await sql.query(`insert into extension_leases (name, holder, until) values ($1, $2, now() + ($3::float8 * interval '1 millisecond'))
         on conflict (name) do update set holder = excluded.holder, until = excluded.until
         where extension_leases.until < now() or extension_leases.holder = excluded.holder returning holder`, [name, holder, ttlMs]);
            return rows[0]?.holder === holder;
        },
        log: postgresLog(sql),
        ext(slug, db) {
            const s = exts.get(slug) ?? postgresExtStore(sql, slug, db, sealer);
            exts.set(slug, s);
            return s;
        },
    };
}
