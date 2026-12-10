import type { DbSchema } from "../manifest/db.js";
import type { Manifest } from "../manifest/schema.js";
import type { DbOp, InstanceInfo, Row, Select, Where } from "../v1/types.js";
import type { Decision } from "./judge.js";
export type Trigger = "ui" | "cron" | "event" | "webhook" | "install";
export interface Badge {
    extension: {
        slug: string;
        installationId: string;
    };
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
export interface Target {
    teamId: string | null;
    appId?: string;
    databaseId?: string;
    serverId?: string;
}
export interface Core {
    run(d: Decision): Promise<unknown>;
    can(userId: string, permission: string, teamId: string | null, resource?: Target | null): Promise<boolean>;
    target?(action: string, input: unknown): Promise<Target | null>;
    instance(): Promise<InstanceInfo>;
    frozen(): Promise<boolean>;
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
    superficial: boolean;
    action: string;
    capability: string | null;
    userPermission: string | null;
    decision: "allow" | "deny";
    reason: string | null;
    target: string | null;
}
export interface DecisionLog {
    openRun(r: Omit<Run, "id" | "startedAt">): Promise<Run>;
    record(row: Omit<DecisionRow, "id" | "seq" | "createdAt">): Promise<void>;
    runs(q?: {
        slug?: string;
        limit?: number;
    }): Promise<Run[]>;
    decisions(runId: string): Promise<DecisionRow[]>;
    prune(now: Date): Promise<number>;
}
export interface ExtStore {
    migrate(next: DbSchema, prev: DbSchema | null): Promise<void>;
    select(table: string, q: Select<Row>): Promise<Row[]>;
    count(table: string, where?: Where<Row>): Promise<number>;
    batch(ops: DbOp[]): Promise<number[]>;
    sizeBytes(): Promise<number>;
    drop(): Promise<void>;
}
export interface HostStore {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    keys(prefix: string): Promise<string[]>;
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
    verified: boolean;
    state: "active" | "incompatible" | "removed";
    teams: "all" | string[];
    quotaMb: number;
    installedAt: string;
    pending: {
        version: string;
        added: string[];
    } | null;
}
