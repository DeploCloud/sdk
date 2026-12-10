import type { AppLimits, JobState, ServerCapacity, ServiceTarget } from "../../v1/types.js";
import type { Addresses } from "./addresses.js";
import type { EngineState } from "./state.js";
export declare function services(s: EngineState, ip: Addresses): {
    actions: {
        "apps.provision_template"(i: {
            teamId: string;
            serverId: string;
            template: string;
            variant?: string;
            name: string;
            limits: AppLimits;
            newEnvironment: boolean;
            domain?: string;
        }): Promise<{
            appId: string;
            environmentId: null;
            jobId: string;
            url: string | null;
        }>;
        "apps.limits.write"(i: {
            appId: string;
            limits: AppLimits;
        }): Promise<{
            appId: string;
        }>;
        "jobs.read": (i: {
            jobId: string;
        }) => Promise<JobState>;
        "services.read"(t: ServiceTarget): Promise<{
            state: import("../../v1/types.js").ServiceState;
            deleteAfter: string | null;
        }>;
        "services.suspend"(t: ServiceTarget): Promise<{
            state: string;
        }>;
        "services.unsuspend"(t: ServiceTarget): Promise<{
            state: string;
        }>;
        "services.terminate"(i: ServiceTarget & {
            graceDays?: number;
        }): Promise<{
            state: string;
            deleteAfter: null;
        } | {
            state: string;
            deleteAfter: string;
        }>;
        "services.cancel_termination"(t: ServiceTarget): Promise<{
            state: string;
        }>;
        "services.move"(i: ServiceTarget & {
            serverId: string;
        }): Promise<{
            jobId: string;
            addresses: {
                from: string;
                to: string;
            }[];
            urls: {
                appId: string;
                url: string | null;
            }[];
        }>;
        "placement.pick"(r: {
            cpuMillis: number;
            memoryMb: number;
            diskGb: number;
            dedicatedIps?: number;
        }): Promise<{
            serverId: string;
        }>;
        "servers.capacity.read": () => Promise<ServerCapacity[]>;
    };
    sweep(): Promise<string[]>;
};
