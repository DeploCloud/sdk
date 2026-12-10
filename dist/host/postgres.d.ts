import { type DbSchema } from "../manifest/index.js";
import type { Sealer } from "./seal.js";
import type { ExtStore, HostStore } from "./types.js";
export interface Sql {
    query(text: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
    transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
}
export declare function postgresExtStore(sql: Sql, slug: string, initial: DbSchema | null, sealer: Sealer): ExtStore;
export declare const HOST_DDL = "\ncreate table if not exists extension_kv (key text primary key, value text not null);\ncreate table if not exists extension_leases (name text primary key, holder text not null, until timestamptz not null);\ncreate table if not exists extension_runs (\n  id text primary key, installation_id text not null, slug text not null, team_id text, user_id text,\n  trigger text not null, main_action text not null, started_at timestamptz not null default now());\ncreate table if not exists extension_decisions (\n  id text primary key, seq bigserial, created_at timestamptz not null default now(),\n  run_id text not null, team_id text, superficial boolean not null, action text not null,\n  capability text, user_permission text, decision text not null, reason text, target text);\ncreate index if not exists extension_decisions_run on extension_decisions (run_id);\ncreate index if not exists extension_decisions_prune on extension_decisions (superficial, created_at);\ncreate index if not exists extension_runs_slug on extension_runs (slug, started_at);";
export declare function postgresHostStore(sql: Sql, sealer: Sealer, holder?: string): Promise<HostStore>;
