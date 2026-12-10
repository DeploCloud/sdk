import type { IpAddress, IpAssignment, IpKind, ServiceTarget } from "../../v1/types.js";
import { type IpRec } from "./records.js";
import type { EngineState } from "./state.js";
export declare function addresses(s: EngineState): {
    pool: () => Promise<IpRec[]>;
    assign: (target: ServiceTarget, kind: IpKind, serverId: string) => Promise<{
        address: string;
        url: string | null;
    }>;
    release: (address: string) => Promise<void>;
    closeHistory: (t: ServiceTarget) => Promise<void>;
    actions: {
        "ip.assign": (i: {
            target: ServiceTarget;
            kind: IpKind;
            serverId: string;
        }) => Promise<{
            address: string;
            url: string | null;
        }>;
        "ip.release"(i: {
            address: string;
        }): Promise<{
            released: boolean;
        }>;
        "ip.pool.read"(i: {
            serverId?: string;
            teamId?: string;
            limit?: number;
            offset?: number;
        }): Promise<IpRec[]>;
        "ip.pool.write"(i: {
            address: string;
            pool: IpAddress["pool"];
        }): Promise<{
            address: string;
            serverId: string;
            assignedTo: {
                teamId: string;
                appId: string | null;
            } | null;
            assignedAt: string | null;
            pool: "out" | IpKind;
        }>;
        "ip.history.read"(i: {
            address?: string;
            teamId?: string;
            limit?: number;
            offset?: number;
        }): Promise<IpAssignment[]>;
        "abuse.lookup"(i: {
            address: string;
            at: string;
        }): Promise<{
            matches: {
                address: string;
                teamId: string;
                appId: string | null;
                from: string;
                to: string | null;
                evidence: string[];
            }[];
        }>;
    };
};
export type Addresses = ReturnType<typeof addresses>;
export declare function hostLabel(address: string): string;
