import type { Core } from "../../host/types.js";
import { type OutboxRec } from "./records.js";
import { type EngineOptions } from "./state.js";
export { ENGINE_DDL, type OutboxRec } from "./records.js";
export type { EngineOptions } from "./state.js";
export declare function deploEngine(o: EngineOptions): {
    core: Core;
    apps: (teamId: string) => Promise<{
        id: string;
        slug: string;
        name: string;
        status: string;
        url: string | null;
        projectId: string | null;
        updatedAt: string;
    }[]>;
    outbox: () => Promise<OutboxRec[]>;
    activate: (token: string, password: string) => Promise<void>;
    signInByLink: (token: string) => Promise<{
        id: string;
        name: string;
        locale: string;
        admin: boolean;
        teams: {
            id: string;
            name: string;
            rank: string;
        }[];
    }>;
    sessions: {
        get: (sid: string) => Promise<{
            exp: number;
        } | null>;
        put: (sid: string, s: {
            exp: number;
        }) => Promise<void>;
        del: (sid: string) => Promise<void>;
        sweep(): Promise<void>;
    };
    sweep(): Promise<string[]>;
    watch: () => Promise<import("./watch.js").Fired[]>;
};
