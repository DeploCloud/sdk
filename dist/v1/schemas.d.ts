import * as z from "zod";
export declare const ACTION_SCHEMAS: {
    "apps.list": {
        input: z.ZodObject<{
            limit: z.ZodOptional<z.ZodNumber>;
            offset: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>;
        output: z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            slug: z.ZodString;
            name: z.ZodString;
            status: z.ZodEnum<{
                busy: "busy";
                deploying: "deploying";
                error: "error";
                running: "running";
                stopped: "stopped";
            }>;
            url: z.ZodNullable<z.ZodString>;
            projectId: z.ZodNullable<z.ZodString>;
            updatedAt: z.ZodString;
        }, z.core.$strip>>;
    };
    "apps.read": {
        input: z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            id: z.ZodString;
            slug: z.ZodString;
            name: z.ZodString;
            status: z.ZodEnum<{
                busy: "busy";
                deploying: "deploying";
                error: "error";
                running: "running";
                stopped: "stopped";
            }>;
            url: z.ZodNullable<z.ZodString>;
            projectId: z.ZodNullable<z.ZodString>;
            updatedAt: z.ZodString;
            latestDeployment: z.ZodNullable<z.ZodObject<{
                id: z.ZodString;
                status: z.ZodEnum<{
                    building: "building";
                    cancelled: "cancelled";
                    failed: "failed";
                    queued: "queued";
                    success: "success";
                }>;
                createdAt: z.ZodString;
                readyAt: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>>;
        }, z.core.$strip>;
    };
    "apps.restart": {
        input: z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            accepted: z.ZodLiteral<true>;
        }, z.core.$strip>;
    };
    "logs.read": {
        input: z.ZodObject<{
            appId: z.ZodString;
            lines: z.ZodOptional<z.ZodNumber>;
            container: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            container: z.ZodString;
            lines: z.ZodArray<z.ZodString>;
            truncated: z.ZodBoolean;
        }, z.core.$strip>;
    };
    "templates.list": {
        input: z.ZodObject<{}, z.core.$strict>;
        output: z.ZodArray<z.ZodObject<{
            slug: z.ZodString;
            name: z.ZodString;
            description: z.ZodString;
            logoUrl: z.ZodNullable<z.ZodString>;
            variants: z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                name: z.ZodString;
            }, z.core.$strip>>;
            versions: z.ZodArray<z.ZodString>;
        }, z.core.$strip>>;
    };
    "users.provision": {
        input: z.ZodObject<{
            email: z.ZodString;
            name: z.ZodString;
            locale: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            userId: z.ZodString;
            created: z.ZodBoolean;
        }, z.core.$strip>;
    };
    "users.update": {
        input: z.ZodObject<{
            userId: z.ZodString;
            email: z.ZodOptional<z.ZodString>;
            name: z.ZodOptional<z.ZodString>;
            locale: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            userId: z.ZodString;
        }, z.core.$strip>;
    };
    "users.activation_link": {
        input: z.ZodObject<{
            userId: z.ZodString;
            validDays: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            url: z.ZodString;
            expiresAt: z.ZodString;
        }, z.core.$strip>;
    };
    "users.sso_link": {
        input: z.ZodObject<{
            userId: z.ZodString;
            teamId: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            url: z.ZodString;
            expiresAt: z.ZodString;
        }, z.core.$strip>;
    };
    "users.export": {
        input: z.ZodObject<{
            userId: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            user: z.ZodObject<{
                id: z.ZodString;
                email: z.ZodString;
                name: z.ZodString;
                locale: z.ZodNullable<z.ZodString>;
                createdAt: z.ZodString;
                lastSignInAt: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>;
            teams: z.ZodArray<z.ZodObject<{
                id: z.ZodString;
                name: z.ZodString;
                role: z.ZodString;
            }, z.core.$strip>>;
            activity: z.ZodArray<z.ZodObject<{
                at: z.ZodString;
                teamId: z.ZodString;
                action: z.ZodString;
                message: z.ZodString;
            }, z.core.$strip>>;
            addresses: z.ZodArray<z.ZodObject<{
                address: z.ZodString;
                serverId: z.ZodString;
                kind: z.ZodEnum<{
                    dedicated: "dedicated";
                    shared: "shared";
                }>;
                teamId: z.ZodString;
                appId: z.ZodNullable<z.ZodString>;
                from: z.ZodString;
                to: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>>;
        }, z.core.$strip>;
    };
    "teams.provision": {
        input: z.ZodObject<{
            name: z.ZodString;
            ownerUserId: z.ZodString;
            quota: z.ZodObject<{
                cpuMillis: z.ZodNumber;
                memoryMb: z.ZodNumber;
                diskGb: z.ZodNumber;
                processes: z.ZodNumber;
                backupGb: z.ZodNumber;
                bandwidthMbit: z.ZodNullable<z.ZodNumber>;
                appsMax: z.ZodNullable<z.ZodNumber>;
                databasesMax: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strict>;
            ceiling: z.ZodArray<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            teamId: z.ZodString;
        }, z.core.$strip>;
    };
    "teams.rename": {
        input: z.ZodObject<{
            teamId: z.ZodString;
            name: z.ZodString;
            from: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            renamed: z.ZodBoolean;
        }, z.core.$strip>;
    };
    "teams.quota.write": {
        input: z.ZodObject<{
            teamId: z.ZodString;
            quota: z.ZodObject<{
                cpuMillis: z.ZodNumber;
                memoryMb: z.ZodNumber;
                diskGb: z.ZodNumber;
                processes: z.ZodNumber;
                backupGb: z.ZodNumber;
                bandwidthMbit: z.ZodNullable<z.ZodNumber>;
                appsMax: z.ZodNullable<z.ZodNumber>;
                databasesMax: z.ZodNullable<z.ZodNumber>;
            }, z.core.$strict>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            teamId: z.ZodString;
        }, z.core.$strip>;
    };
    "apps.provision_template": {
        input: z.ZodObject<{
            teamId: z.ZodString;
            serverId: z.ZodString;
            template: z.ZodString;
            variant: z.ZodOptional<z.ZodString>;
            version: z.ZodOptional<z.ZodString>;
            name: z.ZodString;
            limits: z.ZodObject<{
                cpuMillis: z.ZodNumber;
                memoryMb: z.ZodNumber;
                diskGb: z.ZodNumber;
                processes: z.ZodNumber;
            }, z.core.$strict>;
            newEnvironment: z.ZodBoolean;
            domain: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            appId: z.ZodString;
            environmentId: z.ZodNullable<z.ZodString>;
            jobId: z.ZodString;
            url: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
    };
    "apps.limits.write": {
        input: z.ZodObject<{
            appId: z.ZodString;
            limits: z.ZodObject<{
                cpuMillis: z.ZodNumber;
                memoryMb: z.ZodNumber;
                diskGb: z.ZodNumber;
                processes: z.ZodNumber;
            }, z.core.$strict>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strip>;
    };
    "jobs.read": {
        input: z.ZodObject<{
            jobId: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            id: z.ZodString;
            status: z.ZodEnum<{
                failed: "failed";
                running: "running";
                succeeded: "succeeded";
            }>;
            step: z.ZodNullable<z.ZodString>;
            error: z.ZodNullable<z.ZodObject<{
                code: z.ZodEnum<{
                    BAD_INPUT: "BAD_INPUT";
                    CONFLICT: "CONFLICT";
                    FORBIDDEN: "FORBIDDEN";
                    INTERNAL: "INTERNAL";
                    NOT_FOUND: "NOT_FOUND";
                    RATE_LIMITED: "RATE_LIMITED";
                    SERVER_OUTDATED: "SERVER_OUTDATED";
                    SERVER_UNREACHABLE: "SERVER_UNREACHABLE";
                    TIMEOUT: "TIMEOUT";
                    UNAVAILABLE: "UNAVAILABLE";
                }>;
                message: z.ZodString;
            }, z.core.$strip>>;
            updatedAt: z.ZodString;
        }, z.core.$strip>;
    };
    "services.read": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            state: z.ZodEnum<{
                active: "active";
                deleted: "deleted";
                suspended: "suspended";
                terminating: "terminating";
            }>;
            deleteAfter: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
    };
    "services.suspend": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            state: z.ZodEnum<{
                active: "active";
                deleted: "deleted";
                suspended: "suspended";
                terminating: "terminating";
            }>;
        }, z.core.$strip>;
    };
    "services.unsuspend": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            state: z.ZodEnum<{
                active: "active";
                deleted: "deleted";
                suspended: "suspended";
                terminating: "terminating";
            }>;
        }, z.core.$strip>;
    };
    "services.terminate": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
            graceDays: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
            graceDays: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            state: z.ZodEnum<{
                active: "active";
                deleted: "deleted";
                suspended: "suspended";
                terminating: "terminating";
            }>;
            deleteAfter: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
    };
    "services.cancel_termination": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            state: z.ZodEnum<{
                active: "active";
                deleted: "deleted";
                suspended: "suspended";
                terminating: "terminating";
            }>;
        }, z.core.$strip>;
    };
    "services.move": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
            serverId: z.ZodString;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
            serverId: z.ZodString;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            jobId: z.ZodString;
            addresses: z.ZodArray<z.ZodObject<{
                from: z.ZodString;
                to: z.ZodString;
            }, z.core.$strip>>;
            urls: z.ZodArray<z.ZodObject<{
                appId: z.ZodString;
                url: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>>;
        }, z.core.$strip>;
    };
    "placement.pick": {
        input: z.ZodObject<{
            cpuMillis: z.ZodNumber;
            memoryMb: z.ZodNumber;
            diskGb: z.ZodNumber;
            dedicatedIps: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            serverId: z.ZodString;
        }, z.core.$strip>;
    };
    "ip.assign": {
        input: z.ZodObject<{
            target: z.ZodUnion<readonly [z.ZodObject<{
                teamId: z.ZodString;
            }, z.core.$strict>, z.ZodObject<{
                appId: z.ZodString;
            }, z.core.$strict>]>;
            kind: z.ZodEnum<{
                dedicated: "dedicated";
                shared: "shared";
            }>;
            serverId: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            address: z.ZodString;
            url: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
    };
    "ip.release": {
        input: z.ZodObject<{
            address: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            released: z.ZodLiteral<true>;
        }, z.core.$strip>;
    };
    "ip.pool.read": {
        input: z.ZodObject<{
            limit: z.ZodOptional<z.ZodNumber>;
            offset: z.ZodOptional<z.ZodNumber>;
            serverId: z.ZodOptional<z.ZodString>;
            teamId: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodArray<z.ZodObject<{
            address: z.ZodString;
            serverId: z.ZodString;
            pool: z.ZodEnum<{
                dedicated: "dedicated";
                out: "out";
                shared: "shared";
            }>;
            assignedTo: z.ZodNullable<z.ZodObject<{
                teamId: z.ZodString;
                appId: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>>;
            assignedAt: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>>;
    };
    "ip.pool.write": {
        input: z.ZodObject<{
            address: z.ZodString;
            pool: z.ZodEnum<{
                dedicated: "dedicated";
                out: "out";
                shared: "shared";
            }>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            address: z.ZodString;
            serverId: z.ZodString;
            pool: z.ZodEnum<{
                dedicated: "dedicated";
                out: "out";
                shared: "shared";
            }>;
            assignedTo: z.ZodNullable<z.ZodObject<{
                teamId: z.ZodString;
                appId: z.ZodNullable<z.ZodString>;
            }, z.core.$strip>>;
            assignedAt: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
    };
    "ip.history.read": {
        input: z.ZodObject<{
            limit: z.ZodOptional<z.ZodNumber>;
            offset: z.ZodOptional<z.ZodNumber>;
            address: z.ZodOptional<z.ZodString>;
            teamId: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodArray<z.ZodObject<{
            address: z.ZodString;
            serverId: z.ZodString;
            kind: z.ZodEnum<{
                dedicated: "dedicated";
                shared: "shared";
            }>;
            teamId: z.ZodString;
            appId: z.ZodNullable<z.ZodString>;
            from: z.ZodString;
            to: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>>;
    };
    "servers.capacity.read": {
        input: z.ZodObject<{}, z.core.$strict>;
        output: z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            name: z.ZodString;
            online: z.ZodBoolean;
            offlineReason: z.ZodNullable<z.ZodString>;
            real: z.ZodObject<{
                cpuMillis: z.ZodNumber;
                memoryMb: z.ZodNumber;
                diskGb: z.ZodNumber;
            }, z.core.$strip>;
            sold: z.ZodObject<{
                cpuMillis: z.ZodNumber;
                memoryMb: z.ZodNumber;
                diskGb: z.ZodNumber;
            }, z.core.$strip>;
            cpuOvercommit: z.ZodNumber;
        }, z.core.$strip>>;
    };
    "usage.read": {
        input: z.ZodUnion<readonly [z.ZodObject<{
            teamId: z.ZodString;
            period: z.ZodString;
        }, z.core.$strict>, z.ZodObject<{
            appId: z.ZodString;
            period: z.ZodString;
        }, z.core.$strict>]>;
        output: z.ZodObject<{
            period: z.ZodString;
            cpuSecondsUsed: z.ZodNumber;
            memoryPeakMb: z.ZodNumber;
            diskBytes: z.ZodNumber;
            backupBytes: z.ZodNumber;
            trafficOutBytes: z.ZodNumber;
        }, z.core.$strip>;
    };
    "abuse.lookup": {
        input: z.ZodObject<{
            address: z.ZodString;
            at: z.ZodString;
            windowMinutes: z.ZodOptional<z.ZodNumber>;
            port: z.ZodOptional<z.ZodNumber>;
            url: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>;
        output: z.ZodObject<{
            matches: z.ZodArray<z.ZodObject<{
                address: z.ZodString;
                teamId: z.ZodString;
                appId: z.ZodNullable<z.ZodString>;
                from: z.ZodString;
                to: z.ZodNullable<z.ZodString>;
                evidence: z.ZodArray<z.ZodString>;
            }, z.core.$strip>>;
        }, z.core.$strip>;
    };
    "email.send": {
        input: z.ZodObject<{
            userId: z.ZodString;
            subject: z.ZodString;
            text: z.ZodString;
        }, z.core.$strict>;
        output: z.ZodObject<{
            accepted: z.ZodLiteral<true>;
        }, z.core.$strip>;
    };
    "setup.read": {
        input: z.ZodObject<{}, z.core.$strict>;
        output: z.ZodArray<z.ZodObject<{
            step: z.ZodEnum<{
                appDomain: "appDomain";
                backups: "backups";
                branding: "branding";
                email: "email";
            }>;
            done: z.ZodBoolean;
            problem: z.ZodNullable<z.ZodString>;
            path: z.ZodString;
        }, z.core.$strip>>;
    };
};
