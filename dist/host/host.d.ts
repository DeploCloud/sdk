import { type EventName } from "../v1/events.js";
import { type SlotContent, type SlotName } from "../v1/slots.js";
import type { FetchRequest, FetchResponse } from "../v1/types.js";
import { type EgressPolicy, type Fetch } from "./egress.js";
import { type Invocation } from "./judge.js";
import { type Profile } from "./registry.js";
import { type Runtime, type WorkerCall } from "./runtime/index.js";
import type { Sealer } from "./seal.js";
import type { Core, HostStore, Installation, Trigger } from "./types.js";
export interface HostOptions {
    core: Core;
    store: HostStore;
    runtime: Runtime;
    sealer: Sealer;
    deploVersion: string;
    trustedKeys?: readonly string[];
    egress?: EgressPolicy;
    fetch?: Fetch;
    outbound?: (req: FetchRequest, privateAllowed: readonly string[]) => Promise<FetchResponse>;
    limits?: {
        actionMs?: number;
        invocationMs?: number;
    };
}
export interface Person {
    id: string;
    name: string;
}
export interface Caller {
    user: Person;
    teamId: string | null;
    locale?: string;
}
export interface Session {
    installation: Installation;
    inv: Invocation;
    bridge: (action: string, input: unknown) => Promise<unknown>;
}
export declare function createHost(opts: HostOptions): {
    registry: {
        get: (slug: string) => Promise<Installation | null>;
        list(): Promise<Installation[]>;
        files(slug: string): Promise<Map<string, Uint8Array>>;
        install: (zip: Uint8Array, source?: Exclude<import("./types.js").Source, "profile">, by?: string | null) => Promise<Installation>;
        update: (zip: Uint8Array, source?: import("./types.js").Source, by?: string | null) => Promise<Installation>;
        confirm(slug: string, by?: string | null): Promise<Installation>;
        uninstall(slug: string): Promise<void>;
        preinstall(profile: Profile, packages: Uint8Array[]): Promise<Installation[]>;
        profile: () => Promise<Profile | null>;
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
    preinstall(profile: Profile, packages: Uint8Array[]): Promise<Installation[]>;
    call(slug: string, fn: string, input: unknown, caller: Caller): Promise<unknown>;
    begin: (i: Installation, trigger: Trigger, mainAction: string) => Promise<Session>;
    runIn: (s: Session, call: WorkerCall) => Promise<unknown>;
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
    }, caller: Caller): Promise<{
        slug: string;
        name: string;
        content: SlotContent;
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
    log: import("./types.js").DecisionLog;
    core: Core;
    store: HostStore;
};
export type Host = ReturnType<typeof createHost>;
