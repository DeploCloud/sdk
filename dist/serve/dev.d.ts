import { type Person } from "./server.js";
export declare const DEV_PERSON: Person;
export declare function devOps(dir: string, publicUrl: string): Promise<{
    ops: {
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
        init: (slug: string, path: string, caller: import("../host/host.js").Caller & {
            locale: string;
        }, theme: import("../ui/index.js").Theme) => Promise<import("../ui/index.js").Init>;
        call: (slug: string, fn: string, input: unknown, caller: import("../host/host.js").Caller) => Promise<unknown>;
        slot: (slot: import("../v1/slots.js").SlotName, place: {
            teamId: string;
            appId?: string;
            serverId?: string;
        }, caller: import("../host/host.js").Caller) => Promise<{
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
        inbound: (slug: string, req: import("../host/http.js").Inbound) => Promise<import("../worker/index.js").Response>;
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
        emit: (event: import("../v1/events.js").EventName, payload: unknown) => Promise<{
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
    slug: string;
    stop: () => Promise<void>;
    reload(): Promise<void>;
}>;
export declare function runDev(dir: string): Promise<string>;
