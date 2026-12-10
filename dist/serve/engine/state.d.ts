import type { Sql } from "../../host/postgres.js";
import type { ServiceTarget } from "../../v1/types.js";
import { type Gql, type Mcp } from "../graphql.js";
import { type AppRec, type DeploApp, type Server, type ServiceRec, type TeamRec, type UserRec } from "./records.js";
export interface EngineOptions {
    gql: Gql;
    publicGql: Gql;
    mcp?: Mcp;
    sql: Sql;
    deploUrl: string;
    publicUrl: string;
    brand: string;
    extraAddresses?: Record<string, string[]>;
    ownPermission(name: string): Promise<{
        reach: string;
        defaults: Record<string, boolean>;
    } | null>;
}
export declare function engineState(o: EngineOptions): {
    o: EngineOptions;
    gql: Gql;
    either: <T>(key: string, variants: [string, Record<string, unknown>?][], teamId?: string) => Promise<T>;
    rec: {
        get<T>(kind: string, id: string): Promise<T | null>;
        put(kind: string, id: string, data: unknown): Promise<void>;
        del(kind: string, id: string): Promise<void>;
        take<T>(kind: string, id: string): Promise<T | null>;
        entries<T>(kind: string): Promise<[string, T][]>;
        list<T>(kind: string): Promise<T[]>;
    };
    users: () => Promise<{
        userId: string;
        name: string;
        isInstanceAdmin: boolean;
        suspended: boolean;
    }[]>;
    forgetUsers: () => void;
    servers: () => Promise<Server[]>;
    appsOf: (teamId: string) => Promise<DeploApp[]>;
    appBySlug: (teamId: string, slug: string) => Promise<DeploApp | null>;
    members: (teamId: string) => Promise<{
        userId: string;
        rank: string;
        capabilities: string[] | null;
    }[]>;
    holdingTeam: () => Promise<string>;
    team: (teamId: string) => Promise<TeamRec>;
    user: (userId: string) => Promise<UserRec>;
    appRec: (appId: string) => Promise<AppRec>;
    appsOfTarget: (t: ServiceTarget) => Promise<AppRec[]>;
    service: (t: ServiceTarget) => Promise<ServiceRec>;
    setService: (s: ServiceRec) => Promise<void>;
};
export type EngineState = ReturnType<typeof engineState>;
