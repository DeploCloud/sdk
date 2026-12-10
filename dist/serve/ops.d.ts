import { type Caller, type Host } from "../host/host.js";
import { type Inbound } from "../host/http.js";
import { type Sql } from "../host/postgres.js";
import type { Core } from "../host/types.js";
import type { Brand, Theme } from "../ui/index.js";
import { DeploError } from "../v1/errors.js";
import type { EventName } from "../v1/events.js";
import type { SlotName } from "../v1/slots.js";
export interface ServeConfig {
    deploUrl: string;
    deploToken: string;
    databaseUrl: string;
    secret: string;
    publicUrl: string;
    brand: Brand;
    contract: string;
    trustedKeys: string[];
    profile: string | null;
    packages: string | null;
    extraAddresses: Record<string, string[]>;
    privateAllowed: string[];
    denied: string[];
}
export declare function configFromEnv(): ServeConfig;
export declare function hostOps(c: ServeConfig, sql: Sql): Promise<{
    can: (userId: string, permission: string, teamId: string | null) => Promise<boolean>;
    nav(area: "team" | "instance", userId: string, teamId: string | null): Promise<{
        entries: {
            slug: string;
            name: string;
            area: "team" | "instance";
            icon: string | null;
            home: string;
            pages: import("../host/shell.js").NavPage[];
            entry: string | null;
        }[];
        landing: string | null;
    }>;
    apps: (teamId: string) => Promise<{
        id: string;
        name: string;
        status: string;
        url: string | null;
    }[]>;
    init: (slug: string, path: string, caller: Caller & {
        locale: string;
    }, theme: Theme) => Promise<import("../ui/index.js").Init>;
    call: (slug: string, fn: string, input: unknown, caller: Caller) => Promise<unknown>;
    slot: (slot: SlotName, place: {
        teamId: string;
        appId?: string;
        serverId?: string;
    }, caller: Caller) => Promise<{
        slug: string;
        name: string;
        content: import("../v1/slots.js").SlotContent;
    }[]>;
    destination: (slug: string, purpose: string, url: string) => Promise<string>;
    frame: (slug: string) => Promise<{
        body: string;
        headers: {
            "content-type": string;
            "content-security-policy": string;
            "x-content-type-options": string;
            "cache-control": string;
        };
    }>;
    asset(slug: string, path: string): Promise<{
        body: string;
        headers: {
            "content-type": string;
            "content-security-policy": string;
            "x-content-type-options": string;
            "cache-control": string;
            "access-control-allow-origin": string;
        };
    }>;
    inbound: (slug: string, req: Inbound) => Promise<import("../worker/index.js").Response>;
    list: () => Promise<import("../host/types.js").Installation[]>;
    install: (zip: string) => Promise<import("../host/types.js").Installation>;
    update: (zip: string) => Promise<import("../host/types.js").Installation>;
    confirm: (slug: string) => Promise<import("../host/types.js").Installation>;
    uninstall: (slug: string) => Promise<void>;
    settings: (slug: string) => Promise<{
        type: "secret" | "string" | "url";
        label: string;
        required?: boolean | undefined;
        key: string;
        value: string | null;
        set: boolean;
    }[]>;
    writeSettings: (slug: string, values: Record<string, string | null>) => Promise<void>;
    setTeams: (slug: string, teams: "all" | string[]) => Promise<void>;
    breaker: (slug: string) => Promise<{
        faults: number[];
        trips: number;
        openUntil: number | null;
        lastFault: string | null;
        open: boolean;
    }>;
    resetBreaker: (slug: string) => Promise<void>;
    runs: (slug?: string, limit?: number) => Promise<import("../host/types.js").Run[]>;
    decisions: (runId: string) => Promise<import("../host/types.js").DecisionRow[]>;
    emit: (event: EventName, payload: unknown) => Promise<{
        delivered: string[];
        failed: string[];
    }>;
    outbox: () => Promise<unknown[]>;
    activate: (token: string, password: string) => Promise<void>;
    signInByLink: (token: string) => Promise<unknown>;
    sessionGet: (sid: string) => Promise<unknown>;
    sessionPut: (sid: string, s: {
        exp: number;
    }) => Promise<void>;
    sessionDel: (sid: string) => Promise<void>;
    tick(): Promise<{
        fired: string[];
        failed: string[];
        deleted: string[];
        events: string[];
    }>;
}>;
export interface Engine {
    core: Core;
    apps(teamId: string): Promise<{
        id: string;
        name: string;
        status: string;
        url: string | null;
    }[]>;
    outbox(): Promise<unknown[]>;
    activate(token: string, password: string): Promise<void>;
    signInByLink(token: string): Promise<unknown>;
    sessions: {
        get(sid: string): Promise<unknown>;
        put(sid: string, s: {
            exp: number;
        }): Promise<void>;
        del(sid: string): Promise<void>;
    };
    sweep(): Promise<string[]>;
    watch(): Promise<{
        event: EventName;
        payload: unknown;
    }[]>;
}
export declare function opsFor(host: Host, engine: Engine, c: Pick<ServeConfig, "brand" | "publicUrl">): {
    can: (userId: string, permission: string, teamId: string | null) => Promise<boolean>;
    nav(area: "team" | "instance", userId: string, teamId: string | null): Promise<{
        entries: {
            slug: string;
            name: string;
            area: "team" | "instance";
            icon: string | null;
            home: string;
            pages: import("../host/shell.js").NavPage[];
            entry: string | null;
        }[];
        landing: string | null;
    }>;
    apps: (teamId: string) => Promise<{
        id: string;
        name: string;
        status: string;
        url: string | null;
    }[]>;
    init: (slug: string, path: string, caller: Caller & {
        locale: string;
    }, theme: Theme) => Promise<import("../ui/index.js").Init>;
    call: (slug: string, fn: string, input: unknown, caller: Caller) => Promise<unknown>;
    slot: (slot: SlotName, place: {
        teamId: string;
        appId?: string;
        serverId?: string;
    }, caller: Caller) => Promise<{
        slug: string;
        name: string;
        content: import("../v1/slots.js").SlotContent;
    }[]>;
    destination: (slug: string, purpose: string, url: string) => Promise<string>;
    frame: (slug: string) => Promise<{
        body: string;
        headers: {
            "content-type": string;
            "content-security-policy": string;
            "x-content-type-options": string;
            "cache-control": string;
        };
    }>;
    asset(slug: string, path: string): Promise<{
        body: string;
        headers: {
            "content-type": string;
            "content-security-policy": string;
            "x-content-type-options": string;
            "cache-control": string;
            "access-control-allow-origin": string;
        };
    }>;
    inbound: (slug: string, req: Inbound) => Promise<import("../worker/index.js").Response>;
    list: () => Promise<import("../host/types.js").Installation[]>;
    install: (zip: string) => Promise<import("../host/types.js").Installation>;
    update: (zip: string) => Promise<import("../host/types.js").Installation>;
    confirm: (slug: string) => Promise<import("../host/types.js").Installation>;
    uninstall: (slug: string) => Promise<void>;
    settings: (slug: string) => Promise<{
        type: "secret" | "string" | "url";
        label: string;
        required?: boolean | undefined;
        key: string;
        value: string | null;
        set: boolean;
    }[]>;
    writeSettings: (slug: string, values: Record<string, string | null>) => Promise<void>;
    setTeams: (slug: string, teams: "all" | string[]) => Promise<void>;
    breaker: (slug: string) => Promise<{
        faults: number[];
        trips: number;
        openUntil: number | null;
        lastFault: string | null;
        open: boolean;
    }>;
    resetBreaker: (slug: string) => Promise<void>;
    runs: (slug?: string, limit?: number) => Promise<import("../host/types.js").Run[]>;
    decisions: (runId: string) => Promise<import("../host/types.js").DecisionRow[]>;
    emit: (event: EventName, payload: unknown) => Promise<{
        delivered: string[];
        failed: string[];
    }>;
    outbox: () => Promise<unknown[]>;
    activate: (token: string, password: string) => Promise<void>;
    signInByLink: (token: string) => Promise<unknown>;
    sessionGet: (sid: string) => Promise<unknown>;
    sessionPut: (sid: string, s: {
        exp: number;
    }) => Promise<void>;
    sessionDel: (sid: string) => Promise<void>;
    tick(): Promise<{
        fired: string[];
        failed: string[];
        deleted: string[];
        events: string[];
    }>;
};
export type HostOps = ReturnType<typeof opsFor>;
export declare const NOT_AN_OP: (name: string) => DeploError;
