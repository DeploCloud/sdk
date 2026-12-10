import * as z from "zod";
export declare const EVENTS: {
    readonly "deployment.succeeded": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            appId: z.ZodString;
            appName: z.ZodString;
            deploymentId: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "deployment.failed": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            appId: z.ZodString;
            appName: z.ZodString;
            deploymentId: z.ZodString;
            reason: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "app.down": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            appId: z.ZodString;
            appName: z.ZodString;
            since: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "app.up": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            appId: z.ZodString;
            appName: z.ZodString;
            downForMs: z.ZodNumber;
        }, z.core.$strip>;
    };
    readonly "backup.succeeded": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            backupId: z.ZodString;
            sizeBytes: z.ZodNumber;
        }, z.core.$strip>;
    };
    readonly "backup.failed": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            backupId: z.ZodString;
            reason: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "certificate.expiring": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            appId: z.ZodString;
            appName: z.ZodString;
            domain: z.ZodString;
            expiresAt: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "server.offline": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            serverId: z.ZodString;
            serverName: z.ZodString;
            since: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "server.online": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            serverId: z.ZodString;
            serverName: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "server.disk_low": {
        readonly sensitive: false;
        readonly payload: z.ZodObject<{
            serverId: z.ZodString;
            serverName: z.ZodString;
            freeBytes: z.ZodNumber;
            totalBytes: z.ZodNumber;
        }, z.core.$strip>;
    };
    readonly "security.update_available": {
        readonly sensitive: true;
        readonly payload: z.ZodObject<{
            teamId: z.ZodString;
            appId: z.ZodString;
            appName: z.ZodString;
            image: z.ZodString;
            severity: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "security.login_new_device": {
        readonly sensitive: true;
        readonly payload: z.ZodObject<{
            userId: z.ZodString;
            at: z.ZodString;
            country: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
    };
    readonly "security.two_factor_disabled": {
        readonly sensitive: true;
        readonly payload: z.ZodObject<{
            userId: z.ZodString;
            at: z.ZodString;
        }, z.core.$strip>;
    };
    readonly "security.token_created": {
        readonly sensitive: true;
        readonly payload: z.ZodObject<{
            userId: z.ZodString;
            teamId: z.ZodString;
            at: z.ZodString;
        }, z.core.$strip>;
    };
};
export type EventName = keyof typeof EVENTS;
export type EventPayload<E extends EventName> = z.output<(typeof EVENTS)[E]["payload"]>;
export declare const isEvent: (n: string) => n is EventName;
