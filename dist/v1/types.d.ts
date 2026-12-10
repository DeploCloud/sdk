import type { ActionName, InstanceActionName } from "./catalog.js";
import type { ErrorCode } from "./errors.js";
export type AppStatus = "running" | "stopped" | "deploying" | "busy" | "error";
export interface App {
    id: string;
    slug: string;
    name: string;
    status: AppStatus;
    url: string | null;
    projectId: string | null;
    updatedAt: string;
}
export interface Deployment {
    id: string;
    status: "queued" | "building" | "success" | "failed" | "cancelled";
    createdAt: string;
    readyAt: string | null;
}
export interface Page {
    limit?: number;
    offset?: number;
}
export interface Resources {
    cpuMillis: number;
    memoryMb: number;
    diskGb: number;
}
export interface AppLimits extends Resources {
    processes: number;
}
export interface Quota extends AppLimits {
    backupGb: number;
    bandwidthMbit: number | null;
    appsMax: number | null;
    databasesMax: number | null;
}
export type ServiceTarget = {
    teamId: string;
} | {
    appId: string;
};
export type ServiceState = "active" | "suspended" | "terminating" | "deleted";
export interface JobState {
    id: string;
    status: "running" | "succeeded" | "failed";
    step: string | null;
    error: {
        code: ErrorCode;
        message: string;
    } | null;
    updatedAt: string;
}
export type IpKind = "shared" | "dedicated";
export interface IpAddress {
    address: string;
    serverId: string;
    pool: "out" | IpKind;
    assignedTo: {
        teamId: string;
        appId: string | null;
    } | null;
    assignedAt: string | null;
}
export interface IpAssignment {
    address: string;
    serverId: string;
    kind: IpKind;
    teamId: string;
    appId: string | null;
    from: string;
    to: string | null;
}
export interface ServerCapacity {
    id: string;
    name: string;
    online: boolean;
    offlineReason: string | null;
    real: Resources;
    sold: Resources;
    cpuOvercommit: number;
}
export interface Usage {
    period: string;
    cpuSecondsUsed: number;
    memoryPeakMb: number;
    diskBytes: number;
    backupBytes: number;
    trafficOutBytes: number;
}
export interface AbuseMatch {
    address: string;
    teamId: string;
    appId: string | null;
    from: string;
    to: string | null;
    evidence: string[];
}
export interface UserExport {
    user: {
        id: string;
        email: string;
        name: string;
        locale: string | null;
        createdAt: string;
        lastSignInAt: string | null;
    };
    teams: {
        id: string;
        name: string;
        role: string;
    }[];
    activity: {
        at: string;
        teamId: string;
        action: string;
        message: string;
    }[];
    addresses: IpAssignment[];
}
export interface SetupStep {
    step: "branding" | "appDomain" | "email" | "backups";
    done: boolean;
    problem: string | null;
    path: string;
}
export interface Template {
    slug: string;
    name: string;
    description: string;
    logoUrl: string | null;
    variants: {
        id: string;
        name: string;
    }[];
    versions: string[];
}
export interface TypedActions {
    "apps.list": {
        input: Page;
        output: App[];
    };
    "apps.read": {
        input: {
            appId: string;
        };
        output: App & {
            latestDeployment: Deployment | null;
        };
    };
    "apps.restart": {
        input: {
            appId: string;
        };
        output: {
            accepted: true;
        };
    };
    "logs.read": {
        input: {
            appId: string;
            lines?: number;
            container?: string;
        };
        output: {
            container: string;
            lines: string[];
            truncated: boolean;
        };
    };
    "templates.list": {
        input: Record<string, never>;
        output: Template[];
    };
    "users.provision": {
        input: {
            email: string;
            name: string;
            locale?: string;
        };
        output: {
            userId: string;
            created: boolean;
        };
    };
    "users.update": {
        input: {
            userId: string;
            email?: string;
            name?: string;
            locale?: string;
        };
        output: {
            userId: string;
        };
    };
    "users.activation_link": {
        input: {
            userId: string;
            validDays?: number;
        };
        output: {
            url: string;
            expiresAt: string;
        };
    };
    "users.sso_link": {
        input: {
            userId: string;
            teamId: string;
        };
        output: {
            url: string;
            expiresAt: string;
        };
    };
    "users.export": {
        input: {
            userId: string;
        };
        output: UserExport;
    };
    "teams.provision": {
        input: {
            name: string;
            ownerUserId: string;
            quota: Quota;
            ceiling: string[];
        };
        output: {
            teamId: string;
        };
    };
    "teams.rename": {
        input: {
            teamId: string;
            name: string;
            from?: string;
        };
        output: {
            renamed: boolean;
        };
    };
    "teams.quota.write": {
        input: {
            teamId: string;
            quota: Quota;
        };
        output: {
            teamId: string;
        };
    };
    "apps.provision_template": {
        input: {
            teamId: string;
            serverId: string;
            template: string;
            variant?: string;
            version?: string;
            name: string;
            limits: AppLimits;
            newEnvironment: boolean;
            domain?: string;
        };
        output: {
            appId: string;
            environmentId: string | null;
            jobId: string;
            url: string | null;
        };
    };
    "apps.limits.write": {
        input: {
            appId: string;
            limits: AppLimits;
        };
        output: {
            appId: string;
        };
    };
    "jobs.read": {
        input: {
            jobId: string;
        };
        output: JobState;
    };
    "services.read": {
        input: ServiceTarget;
        output: {
            state: ServiceState;
            deleteAfter: string | null;
        };
    };
    "services.suspend": {
        input: ServiceTarget;
        output: {
            state: ServiceState;
        };
    };
    "services.unsuspend": {
        input: ServiceTarget;
        output: {
            state: ServiceState;
        };
    };
    "services.terminate": {
        input: ServiceTarget & {
            graceDays?: number;
        };
        output: {
            state: ServiceState;
            deleteAfter: string | null;
        };
    };
    "services.cancel_termination": {
        input: ServiceTarget;
        output: {
            state: ServiceState;
        };
    };
    "services.move": {
        input: ServiceTarget & {
            serverId: string;
        };
        output: {
            jobId: string;
            addresses: {
                from: string;
                to: string;
            }[];
            urls: {
                appId: string;
                url: string | null;
            }[];
        };
    };
    "placement.pick": {
        input: Resources & {
            dedicatedIps?: number;
        };
        output: {
            serverId: string;
        };
    };
    "ip.assign": {
        input: {
            target: ServiceTarget;
            kind: IpKind;
            serverId: string;
        };
        output: {
            address: string;
            url: string | null;
        };
    };
    "ip.release": {
        input: {
            address: string;
        };
        output: {
            released: true;
        };
    };
    "ip.pool.read": {
        input: Page & {
            serverId?: string;
            teamId?: string;
        };
        output: IpAddress[];
    };
    "ip.pool.write": {
        input: {
            address: string;
            pool: IpAddress["pool"];
        };
        output: IpAddress;
    };
    "ip.history.read": {
        input: Page & {
            address?: string;
            teamId?: string;
        };
        output: IpAssignment[];
    };
    "servers.capacity.read": {
        input: Record<string, never>;
        output: ServerCapacity[];
    };
    "usage.read": {
        input: ServiceTarget & {
            period: string;
        };
        output: Usage;
    };
    "abuse.lookup": {
        input: {
            address: string;
            at: string;
            windowMinutes?: number;
            port?: number;
            url?: string;
        };
        output: {
            matches: AbuseMatch[];
        };
    };
    "email.send": {
        input: {
            userId: string;
            subject: string;
            text: string;
        };
        output: {
            accepted: true;
        };
    };
    "setup.read": {
        input: Record<string, never>;
        output: SetupStep[];
    };
}
export type AnyAction = ActionName | InstanceActionName;
export type ActionInput<A extends AnyAction> = A extends keyof TypedActions ? TypedActions[A]["input"] : Record<string, unknown>;
export type ActionOutput<A extends AnyAction> = A extends keyof TypedActions ? TypedActions[A]["output"] : unknown;
export type Scalar = string | number | boolean | null;
export type Row = Record<string, Scalar>;
export interface Ops<V> {
    ne?: V;
    in?: V[];
    gt?: V;
    gte?: V;
    lt?: V;
    lte?: V;
    contains?: string;
}
export type Where<R extends Row> = {
    [K in keyof R]?: R[K] | Ops<R[K]>;
} & {
    or?: Where<R>[];
};
export interface Select<R extends Row> extends Page {
    where?: Where<R>;
    orderBy?: [keyof R & string, "asc" | "desc"][];
}
export type DbOp = {
    op: "insert";
    table: string;
    rows: Row[];
} | {
    op: "update";
    table: string;
    where: Where<Row>;
    set: Row;
} | {
    op: "delete";
    table: string;
    where: Where<Row>;
};
export interface FetchRequest {
    url: string;
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
}
export interface FetchResponse {
    status: number;
    headers: Record<string, string>;
    body: string;
}
export interface HostCalls {
    "db.select": {
        input: {
            table: string;
        } & Select<Row>;
        output: Row[];
    };
    "db.count": {
        input: {
            table: string;
            where?: Where<Row>;
        };
        output: {
            count: number;
        };
    };
    "db.insert": {
        input: {
            table: string;
            rows: Row[];
        };
        output: {
            count: number;
        };
    };
    "db.update": {
        input: {
            table: string;
            where: Where<Row>;
            set: Row;
        };
        output: {
            count: number;
        };
    };
    "db.delete": {
        input: {
            table: string;
            where: Where<Row>;
        };
        output: {
            count: number;
        };
    };
    "db.batch": {
        input: {
            ops: DbOp[];
        };
        output: {
            counts: number[];
        };
    };
    "settings.read": {
        input: Record<string, never>;
        output: Record<string, string | null>;
    };
    "net.fetch": {
        input: FetchRequest;
        output: FetchResponse;
    };
    "crypto.random": {
        input: {
            bytes: number;
        };
        output: {
            base64url: string;
        };
    };
    "crypto.sha256": {
        input: {
            data: string;
        };
        output: {
            hex: string;
        };
    };
    "crypto.hmac": {
        input: {
            key: string;
            data: string;
        };
        output: {
            hex: string;
        };
    };
    "locale.messages": {
        input: {
            locale: string;
        };
        output: Record<string, string>;
    };
    "instance.info": {
        input: Record<string, never>;
        output: InstanceInfo;
    };
}
export interface InstanceInfo {
    url: string;
    name: string;
    locale: string;
}
