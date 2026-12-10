import type { Core, Installation } from "../host/types.js";
import type { DbSchema } from "../manifest/db.js";
import type { Manifest } from "../manifest/schema.js";
import { HTTP_STATUS } from "../v1/errors.js";
import type { EventName } from "../v1/events.js";
import type { SlotName } from "../v1/slots.js";
import type { FetchRequest, FetchResponse, InstanceInfo } from "../v1/types.js";
import type { Response, WorkerDefinition } from "../worker/index.js";
export { HTTP_STATUS };
type Action = (input: never) => unknown;
export interface TestHostOptions {
    manifest: Manifest;
    db?: DbSchema | null;
    settings?: Record<string, string | null>;
    actions?: Record<string, Action>;
    fetch?: (req: FetchRequest) => FetchResponse | Promise<FetchResponse>;
    messages?: Record<string, Record<string, string>>;
    instance?: Partial<InstanceInfo>;
    can?: (userId: string, permission: string, teamId: string | null) => boolean;
    pollMs?: number;
    limits?: {
        actionMs?: number;
        invocationMs?: number;
        perMinute?: number;
    };
}
export interface Caller {
    user?: {
        id: string;
        name: string;
    };
    teamId?: string | null;
    locale?: string;
}
export declare function createTestHost(opts: TestHostOptions): {
    host: {
        registry: {
            get: (slug: string) => Promise<Installation | null>;
            list(): Promise<Installation[]>;
            files(slug: string): Promise<Map<string, Uint8Array>>;
            install: (zip: Uint8Array, source?: Exclude<import("../host/types.js").Source, "profile">, by?: string | null) => Promise<Installation>;
            update: (zip: Uint8Array, source?: import("../host/types.js").Source, by?: string | null) => Promise<Installation>;
            confirm(slug: string, by?: string | null): Promise<Installation>;
            uninstall(slug: string): Promise<void>;
            preinstall(profile: import("../host/registry.js").Profile, packages: Uint8Array[]): Promise<Installation[]>;
            profile: () => Promise<import("../host/registry.js").Profile | null>;
            setTeams(slug: string, teams: Installation["teams"]): Promise<void>;
            setQuota(slug: string, quotaMb: number): Promise<void>;
            setState(slug: string, state: Installation["state"]): Promise<void>;
            writeSettings(slug: string, values: Record<string, string | null>): Promise<void>;
            settings(slug: string): Promise<Record<string, string | null>>;
            describeSettings(slug: string): Promise<{
                type: "secret" | "string" | "url";
                label: string;
                required?: boolean | undefined;
                key: string;
                value: string | null;
                set: boolean;
            }[]>;
            approve(slug: string, purpose: string, url: string): Promise<string>;
            allowPrivate(slug: string, host: string): Promise<void>;
            privateDestinations: (slug: string) => Promise<string[]>;
            approved: (slug: string) => Promise<Record<string, string[]>>;
        };
        install(zip: Uint8Array, by?: string | null): Promise<Installation>;
        update(zip: Uint8Array, by?: string | null): Promise<Installation>;
        confirm(slug: string, by?: string | null): Promise<Installation>;
        uninstall(slug: string): Promise<void>;
        preinstall(profile: import("../host/registry.js").Profile, packages: Uint8Array[]): Promise<Installation[]>;
        call(slug: string, fn: string, input: unknown, caller: import("../host/host.js").Caller): Promise<unknown>;
        begin: (i: Installation, trigger: import("../host/types.js").Trigger, mainAction: string) => Promise<import("../host/host.js").Session>;
        runIn: (s: import("../host/host.js").Session, call: import("../host/runtime/dispatch.js").WorkerCall) => Promise<unknown>;
        tick(now?: Date): Promise<{
            fired: string[];
            failed: string[];
        }>;
        emit(event: EventName, payload: unknown): Promise<{
            delivered: string[];
            failed: string[];
        }>;
        slot(slot: SlotName, place: {
            teamId: string;
            appId?: string;
            serverId?: string;
        }, caller: import("../host/host.js").Caller): Promise<{
            slug: string;
            name: string;
            content: import("../v1/slots.js").SlotContent;
        }[]>;
        messages: (slug: string, locale: string) => Promise<Record<string, string>>;
        breaker(slug: string): Promise<{
            faults: number[];
            trips: number;
            openUntil: number | null;
            lastFault: string | null;
            open: boolean;
        }>;
        resetBreaker(slug: string): Promise<void>;
        log: import("../host/types.js").DecisionLog;
        core: Core;
        store: import("../host/types.js").HostStore;
    };
    bridge: {
        call: (action: string, input: unknown) => Promise<unknown>;
    };
    tables: Map<string, import("../v1/types.js").Row[]>;
    calls: {
        action: string;
        input: unknown;
    }[];
    fetches: FetchRequest[];
    approve(purpose: string, url: string): {
        id: string;
        url: string;
    };
    run<T = unknown>(worker: WorkerDefinition, name: string, input?: unknown, caller?: Caller): Promise<T>;
    schedule(worker: WorkerDefinition, id: string, firedAt?: string): Promise<unknown>;
    emit(worker: WorkerDefinition, event: EventName, payload: unknown): Promise<{
        delivered: string[];
        failed: string[];
    }>;
    slot(worker: WorkerDefinition, slot: SlotName, place: {
        teamId: string;
        appId?: string;
        serverId?: string;
    }, caller?: Caller): Promise<{
        slug: string;
        name: string;
        content: import("../v1/slots.js").SlotContent;
    }[]>;
    request(worker: WorkerDefinition, method: string, url: string, init?: {
        body?: unknown;
        bearer?: string;
        headers?: Record<string, string>;
        ip?: string;
    }): Promise<Response>;
};
export type TestHost = ReturnType<typeof createTestHost>;
