import type { IpAssignment, Quota } from "../../v1/types.js";
import { type OutboxRec } from "./records.js";
import type { EngineState } from "./state.js";
export declare function accounts(s: EngineState): {
    actions: {
        "users.provision"(i: {
            email: string;
            name: string;
            locale?: string;
        }): Promise<{
            userId: string;
            created: boolean;
        }>;
        "users.update"(i: {
            userId: string;
            email?: string;
            name?: string;
            locale?: string;
        }): Promise<{
            userId: string;
        }>;
        "users.activation_link"(i: {
            userId: string;
            validDays?: number;
        }): Promise<{
            url: string;
            expiresAt: string;
        }>;
        "users.sso_link"(i: {
            userId: string;
            teamId: string;
        }): Promise<{
            url: string;
            expiresAt: string;
        }>;
        "users.export"(i: {
            userId: string;
        }): Promise<{
            user: {
                id: string;
                email: string;
                name: string;
                locale: string | null;
                createdAt: string;
                lastSignInAt: null;
            };
            teams: {
                id: string;
                name: string;
                role: string;
            }[];
            activity: never[];
            addresses: IpAssignment[];
        }>;
        "teams.provision"(i: {
            name: string;
            ownerUserId: string;
            quota: Quota;
            ceiling: string[];
        }): Promise<{
            teamId: string;
        }>;
        "teams.rename"(i: {
            teamId: string;
            name: string;
            from?: string;
        }): Promise<{
            renamed: boolean;
        }>;
        "teams.quota.write"(i: {
            teamId: string;
            quota: Quota;
        }): Promise<{
            teamId: string;
        }>;
        "email.send"(i: {
            userId: string;
            subject: string;
            text: string;
        }): Promise<{
            accepted: boolean;
        }>;
    };
    outbox: () => Promise<OutboxRec[]>;
    signInByLink(token: string): Promise<{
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
    activate(token: string, password: string): Promise<void>;
};
