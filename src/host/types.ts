import type { DbSchema } from "../manifest/db.js";
import type { Manifest } from "../manifest/schema.js";
import type { DbOp, InstanceInfo, Row, Select, Where } from "../v1/types.js";
import type { Decision } from "./judge.js";

// What started a run of the worker (extension-architecture.md section 8).
export type Trigger = "ui" | "cron" | "event" | "webhook" | "install";

// ADR-0053: the identity lib/data checks. userId is null when the extension works alone,
// and the badge carries the one capability of the action in progress, nothing else.
export interface Badge {
  extension: { slug: string; installationId: string };
  userId: string | null;
  capability: string;
  teamId: string | null;
  runId: string;
}

export interface Alert {
  slug: string;
  title: string;
  body: string;
}

// What an action names, as the core reads it: the team it belongs to and the resource itself.
export interface Target {
  teamId: string | null;
  appId?: string;
  databaseId?: string;
  serverId?: string;
}

// Deplo's side of the boundary: lib/data behind the badge, the person's permissions, the instance.
export interface Core {
  // Only the Giudice makes a Decision, so nothing reaches Deplo's Esecutore without one.
  run(d: Decision): Promise<unknown>;
  // Re-read on every call: a function permission, a Deplo capability or an instance permission,
  // judged on the resource when the action names one (a role scoped to a folder holds it only there).
  can(
    userId: string,
    permission: string,
    teamId: string | null,
    resource?: Target | null,
  ): Promise<boolean>;
  // The team of the App, database or server the input names, not the caller's; null when none.
  target?(action: string, input: unknown): Promise<Target | null>;
  instance(): Promise<InstanceInfo>;
  // A Deplo move freezes the new instance: no trigger fires and no write lands.
  frozen(): Promise<boolean>;
  // The admin's alert channels, for a breaker that opens.
  alert(a: Alert): Promise<void>;
}

export interface Run {
  id: string;
  installationId: string;
  slug: string;
  teamId: string | null;
  userId: string | null;
  trigger: Trigger;
  mainAction: string;
  startedAt: string;
}

export interface DecisionRow {
  id: string;
  seq: number;
  createdAt: string;
  runId: string;
  teamId: string | null;
  // Deleted after 14 days: an allowed read. Every write and every deny stays.
  superficial: boolean;
  action: string;
  capability: string | null;
  userPermission: string | null;
  decision: "allow" | "deny";
  reason: string | null;
  target: string | null;
}

// Written before acting: a failed write refuses the action (fail-closed).
export interface DecisionLog {
  openRun(r: Omit<Run, "id" | "startedAt">): Promise<Run>;
  record(row: Omit<DecisionRow, "id" | "seq" | "createdAt">): Promise<void>;
  runs(q?: { slug?: string; limit?: number }): Promise<Run[]>;
  decisions(runId: string): Promise<DecisionRow[]>;
  prune(now: Date): Promise<number>;
}

// The extension's own schema, ext_<slug>.
export interface ExtStore {
  migrate(next: DbSchema, prev: DbSchema | null): Promise<void>;
  select(table: string, q: Select<Row>): Promise<Row[]>;
  count(table: string, where?: Where<Row>): Promise<number>;
  // All or nothing.
  batch(ops: DbOp[]): Promise<number[]>;
  sizeBytes(): Promise<number>;
  drop(): Promise<void>;
}

// The host's own state: the registry, approvals, leases and the log.
export interface HostStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
  // True for the one panel that holds the lease until ttl runs out (scheduler_lease).
  lease(name: string, ttlMs: number): Promise<boolean>;
  log: DecisionLog;
  ext(slug: string, db: DbSchema | null): ExtStore;
}

export type Source = "profile" | "marketplace" | "upload";

export interface Installation {
  id: string;
  slug: string;
  version: string;
  manifest: Manifest;
  db: DbSchema | null;
  source: Source;
  // Signed by a key Deplo trusts; an upload without a signature is "not verified".
  verified: boolean;
  state: "active" | "incompatible" | "removed";
  // v1: every team. Per-team activation is only this filter.
  teams: "all" | string[];
  quotaMb: number;
  installedAt: string;
  // An update that asks for more waits here until the admin confirms; the old one keeps running.
  pending: { version: string; added: string[] } | null;
}
