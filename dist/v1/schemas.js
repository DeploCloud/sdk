import * as z from "zod";
import { ERROR_CODES } from "./errors.js";
// The v1 contract at runtime: the Giudice checks every input, and every output before it leaves.
const id = z.string().min(1).max(128);
const iso = z.string().min(1);
const page = {
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
};
const none = z.strictObject({});
const resources = {
    cpuMillis: z.number().int().min(0),
    memoryMb: z.number().int().min(0),
    diskGb: z.number().min(0),
};
const limits = z.strictObject({ ...resources, processes: z.number().int().min(0) });
const quota = z.strictObject({
    ...resources,
    processes: z.number().int().min(0),
    backupGb: z.number().min(0),
    bandwidthMbit: z.number().int().min(0).nullable(),
    appsMax: z.number().int().min(0).nullable(),
    databasesMax: z.number().int().min(0).nullable(),
});
const target = z.union([z.strictObject({ teamId: id }), z.strictObject({ appId: id })]);
const withTarget = (extra) => z.union([z.strictObject({ teamId: id, ...extra }), z.strictObject({ appId: id, ...extra })]);
const state = z.enum(["active", "suspended", "terminating", "deleted"]);
const kind = z.enum(["shared", "dedicated"]);
const appStatus = z.enum(["running", "stopped", "deploying", "busy", "error"]);
const app = z.object({
    id,
    slug: z.string(),
    name: z.string(),
    status: appStatus,
    url: z.string().nullable(),
    projectId: z.string().nullable(),
    updatedAt: iso,
});
const deployment = z.object({
    id,
    status: z.enum(["queued", "building", "success", "failed", "cancelled"]),
    createdAt: iso,
    readyAt: iso.nullable(),
});
const job = z.object({
    id,
    status: z.enum(["running", "succeeded", "failed"]),
    step: z.string().nullable(),
    error: z.object({ code: z.enum(ERROR_CODES), message: z.string() }).nullable(),
    updatedAt: iso,
});
const assignment = z.object({
    address: z.string(),
    serverId: id,
    kind,
    teamId: id,
    appId: id.nullable(),
    from: iso,
    to: iso.nullable(),
});
const ipAddress = z.object({
    address: z.string(),
    serverId: id,
    pool: z.enum(["out", "shared", "dedicated"]),
    assignedTo: z.object({ teamId: id, appId: id.nullable() }).nullable(),
    assignedAt: iso.nullable(),
});
const link = z.object({ url: z.string(), expiresAt: iso });
const email = z.string().email().max(254);
const locale = z.string().min(2).max(10);
export const ACTION_SCHEMAS = {
    "apps.list": { input: z.strictObject(page), output: z.array(app) },
    "apps.read": {
        input: z.strictObject({ appId: id }),
        output: app.extend({ latestDeployment: deployment.nullable() }),
    },
    "apps.restart": {
        input: z.strictObject({ appId: id }),
        output: z.object({ accepted: z.literal(true) }),
    },
    "logs.read": {
        input: z.strictObject({
            appId: id,
            lines: z.number().int().min(1).max(500).optional(),
            container: z.string().max(128).optional(),
        }),
        output: z.object({ container: z.string(), lines: z.array(z.string()), truncated: z.boolean() }),
    },
    "templates.list": {
        input: none,
        output: z.array(z.object({
            slug: z.string(),
            name: z.string(),
            description: z.string(),
            logoUrl: z.string().nullable(),
            variants: z.array(z.object({ id: z.string(), name: z.string() })),
            versions: z.array(z.string()),
        })),
    },
    "users.provision": {
        input: z.strictObject({ email, name: z.string().min(1).max(120), locale: locale.optional() }),
        output: z.object({ userId: id, created: z.boolean() }),
    },
    "users.update": {
        input: z.strictObject({
            userId: id,
            email: email.optional(),
            name: z.string().min(1).max(120).optional(),
            locale: locale.optional(),
        }),
        output: z.object({ userId: id }),
    },
    "users.activation_link": {
        input: z.strictObject({ userId: id, validDays: z.number().int().min(1).max(30).optional() }),
        output: link,
    },
    "users.sso_link": { input: z.strictObject({ userId: id, teamId: id }), output: link },
    "users.export": {
        input: z.strictObject({ userId: id }),
        output: z.object({
            user: z.object({
                id,
                email: z.string(),
                name: z.string(),
                locale: z.string().nullable(),
                createdAt: iso,
                lastSignInAt: iso.nullable(),
            }),
            teams: z.array(z.object({ id, name: z.string(), role: z.string() })),
            activity: z.array(z.object({ at: iso, teamId: id, action: z.string(), message: z.string() })),
            addresses: z.array(assignment),
        }),
    },
    "teams.provision": {
        input: z.strictObject({
            name: z.string().min(1).max(64),
            ownerUserId: id,
            quota,
            ceiling: z.array(z.string()),
        }),
        output: z.object({ teamId: id }),
    },
    "teams.rename": {
        input: z.strictObject({
            teamId: id,
            name: z.string().min(1).max(64),
            from: z.string().optional(),
        }),
        output: z.object({ renamed: z.boolean() }),
    },
    "teams.quota.write": {
        input: z.strictObject({ teamId: id, quota }),
        output: z.object({ teamId: id }),
    },
    "apps.provision_template": {
        input: z.strictObject({
            teamId: id,
            serverId: id,
            template: z.string().min(1).max(128),
            variant: z.string().max(128).optional(),
            version: z.string().max(64).optional(),
            name: z.string().min(1).max(64),
            limits,
            newEnvironment: z.boolean(),
            domain: z.string().max(253).optional(),
        }),
        output: z.object({
            appId: id,
            environmentId: id.nullable(),
            jobId: id,
            url: z.string().nullable(),
        }),
    },
    "apps.limits.write": {
        input: z.strictObject({ appId: id, limits }),
        output: z.object({ appId: id }),
    },
    "jobs.read": { input: z.strictObject({ jobId: id }), output: job },
    "services.read": {
        input: target,
        output: z.object({ state, deleteAfter: iso.nullable() }),
    },
    "services.suspend": { input: target, output: z.object({ state }) },
    "services.unsuspend": { input: target, output: z.object({ state }) },
    "services.terminate": {
        input: withTarget({ graceDays: z.number().int().min(0).max(365).optional() }),
        output: z.object({ state, deleteAfter: iso.nullable() }),
    },
    "services.cancel_termination": { input: target, output: z.object({ state }) },
    "services.move": {
        input: withTarget({ serverId: id }),
        output: z.object({
            jobId: id,
            addresses: z.array(z.object({ from: z.string(), to: z.string() })),
            urls: z.array(z.object({ appId: id, url: z.string().nullable() })),
        }),
    },
    "placement.pick": {
        input: z.strictObject({
            ...resources,
            dedicatedIps: z.number().int().min(0).max(64).optional(),
        }),
        output: z.object({ serverId: id }),
    },
    "ip.assign": {
        input: z.strictObject({ target, kind, serverId: id }),
        output: z.object({ address: z.string(), url: z.string().nullable() }),
    },
    "ip.release": {
        input: z.strictObject({ address: z.string() }),
        output: z.object({ released: z.literal(true) }),
    },
    "ip.pool.read": {
        input: z.strictObject({ ...page, serverId: id.optional(), teamId: id.optional() }),
        output: z.array(ipAddress),
    },
    "ip.pool.write": {
        input: z.strictObject({ address: z.string(), pool: z.enum(["out", "shared", "dedicated"]) }),
        output: ipAddress,
    },
    "ip.history.read": {
        input: z.strictObject({ ...page, address: z.string().optional(), teamId: id.optional() }),
        output: z.array(assignment),
    },
    "servers.capacity.read": {
        input: none,
        output: z.array(z.object({
            id,
            name: z.string(),
            online: z.boolean(),
            offlineReason: z.string().nullable(),
            real: z.object(resources),
            sold: z.object(resources),
            cpuOvercommit: z.number(),
        })),
    },
    "usage.read": {
        input: withTarget({ period: z.string().regex(/^\d{4}-\d{2}$/) }),
        output: z.object({
            period: z.string(),
            cpuSecondsUsed: z.number(),
            memoryPeakMb: z.number(),
            diskBytes: z.number(),
            backupBytes: z.number(),
            trafficOutBytes: z.number(),
        }),
    },
    "abuse.lookup": {
        input: z.strictObject({
            address: z.string(),
            at: iso,
            windowMinutes: z.number().int().min(1).max(1440).optional(),
            port: z.number().int().min(1).max(65535).optional(),
            url: z.string().max(2048).optional(),
        }),
        output: z.object({
            matches: z.array(z.object({
                address: z.string(),
                teamId: id,
                appId: id.nullable(),
                from: iso,
                to: iso.nullable(),
                evidence: z.array(z.string()),
            })),
        }),
    },
    "email.send": {
        input: z.strictObject({
            userId: id,
            subject: z.string().min(1).max(200),
            text: z.string().min(1).max(20_000),
        }),
        output: z.object({ accepted: z.literal(true) }),
    },
    "setup.read": {
        input: none,
        output: z.array(z.object({
            step: z.enum(["branding", "appDomain", "email", "backups"]),
            done: z.boolean(),
            problem: z.string().nullable(),
            path: z.string(),
        })),
    },
};
