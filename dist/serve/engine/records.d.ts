import type { Sql } from "../../host/postgres.js";
import { type ErrorCode } from "../../v1/errors.js";
import type { AppLimits, IpAddress, JobState, Quota, ServiceState, ServiceTarget } from "../../v1/types.js";
export declare const no: (code: ErrorCode, m: string) => never;
export declare const now: () => string;
export declare const ENGINE_DDL = "create table if not exists engine_records (\n  kind text not null, id text not null, data text not null, primary key (kind, id))";
export declare function records(sql: Sql): {
    get<T>(kind: string, id: string): Promise<T | null>;
    put(kind: string, id: string, data: unknown): Promise<void>;
    del(kind: string, id: string): Promise<void>;
    take<T>(kind: string, id: string): Promise<T | null>;
    entries<T>(kind: string): Promise<[string, T][]>;
    list<T>(kind: string): Promise<T[]>;
};
export interface UserRec {
    userId: string;
    email: string;
    name: string;
    locale: string | null;
    createdAt: string;
    active: boolean;
}
export interface TeamRec {
    teamId: string;
    name: string;
    owner: string;
    quota: Quota;
    ceiling: string[];
}
export interface AppRec {
    appId: string;
    teamId: string;
    slug: string;
    serverId: string;
    limits: AppLimits;
}
export interface ServiceRec {
    key: string;
    state: ServiceState;
    deleteAfter: string | null;
}
export interface JobRec extends JobState {
    kind: "deploy" | "move";
    teamId: string;
    slugs: string[];
    serverId: string | null;
}
export interface IpRec {
    address: string;
    serverId: string;
    pool: IpAddress["pool"];
    assignedTo: {
        teamId: string;
        appId: string | null;
    } | null;
    assignedAt: string | null;
}
export interface LinkRec {
    token: string;
    userId: string;
    expiresAt: string;
    usedAt: string | null;
}
export interface OutboxRec {
    id: string;
    at: string;
    to: string;
    subject: string;
    text: string;
}
export interface Server {
    id: string;
    name: string;
    ip: string | null;
    host: string | null;
    status: string;
    cpuCores: number | null;
    memoryMb: number | null;
    diskGb: number | null;
}
export interface DeploApp {
    id: string;
    slug: string;
    name: string;
    status: string;
    serverId: string | null;
    productionUrl: string | null;
    projectId: string | null;
    updatedAt: string | null;
    latestDeployment: {
        id: string;
        status: string;
        createdAt: string | null;
        readyAt: string | null;
    } | null;
}
export type Records = ReturnType<typeof records>;
type Usage = {
    cpuMillis: number;
    memoryMb: number;
    diskGb: number;
};
export declare const keyOf: (t: ServiceTarget) => string;
export declare const APP_FIELDS = "id slug name status serverId productionUrl projectId updatedAt latestDeployment { id status createdAt readyAt }";
export declare const limitsOf: (apps: AppRec[]) => Usage;
export declare const fits: (q: Quota, u: Usage) => boolean;
export declare function toApp(a: DeploApp): {
    id: string;
    slug: string;
    name: string;
    status: string;
    url: string | null;
    projectId: string | null;
    updatedAt: string;
};
export declare function toAppWithDeploy(a: DeploApp): {
    id: string;
    slug: string;
    name: string;
    status: string;
    url: string | null;
    projectId: string | null;
    updatedAt: string;
    latestDeployment: {
        id: string;
        status: string;
        createdAt: string;
        readyAt: string | null;
    } | null;
};
export {};
