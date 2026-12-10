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

// Resources as the instance actions count them: 1000 cpuMillis is one core.
export interface Resources {
  cpuMillis: number;
  memoryMb: number;
  diskGb: number;
}

export interface AppLimits extends Resources {
  processes: number;
}

// A team's quota; null means no cap on that line.
export interface Quota extends AppLimits {
  backupGb: number;
  bandwidthMbit: number | null;
  appsMax: number | null;
  databasesMax: number | null;
}

// What a sold service is in Deplo: a whole team (Managed) or one App (single App).
export type ServiceTarget = { teamId: string } | { appId: string };
export type ServiceState = "active" | "suspended" | "terminating" | "deleted";

export interface JobState {
  id: string;
  status: "running" | "succeeded" | "failed";
  // What the job is doing now, or where it stopped.
  step: string | null;
  error: { code: ErrorCode; message: string } | null;
  updatedAt: string;
}

export type IpKind = "shared" | "dedicated";

export interface IpAddress {
  address: string;
  serverId: string;
  // "out": seen on the host but not in the pool.
  pool: "out" | IpKind;
  assignedTo: { teamId: string; appId: string | null } | null;
  assignedAt: string | null;
}

// One holder of an address over time; to is null while it still holds it.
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
  // Sold CPU over real CPU; RAM and disk are never oversold.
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
  // The log lines that tie the address to the App at that time.
  evidence: string[];
}

// What Deplo holds on a person, for a right-of-access request.
export interface UserExport {
  user: {
    id: string;
    email: string;
    name: string;
    locale: string | null;
    createdAt: string;
    lastSignInAt: string | null;
  };
  teams: { id: string; name: string; role: string }[];
  activity: { at: string; teamId: string; action: string; message: string }[];
  addresses: IpAssignment[];
}

// A first-run step of the panel itself; problem says why a step someone started is not done.
export interface SetupStep {
  step: "branding" | "appDomain" | "email" | "backups";
  done: boolean;
  problem: string | null;
  // The panel page that settles it.
  path: string;
}

export interface Template {
  slug: string;
  name: string;
  description: string;
  logoUrl: string | null;
  variants: { id: string; name: string }[];
  // Newest first; "latest" always follows the catalog.
  versions: string[];
}

// The actions whose input and output v1 has fixed; the rest of the catalog is untyped for now.
export interface TypedActions {
  "apps.list": { input: Page; output: App[] };
  "apps.read": {
    input: { appId: string };
    output: App & { latestDeployment: Deployment | null };
  };
  "apps.restart": { input: { appId: string }; output: { accepted: true } };
  "logs.read": {
    input: { appId: string; lines?: number; container?: string };
    output: { container: string; lines: string[]; truncated: boolean };
  };

  // The template catalog this Deplo offers, the one the New App funnel shows.
  "templates.list": { input: Record<string, never>; output: Template[] };

  // Instance actions, for a DeploCloud extension a profile preinstalls.
  "users.provision": {
    input: { email: string; name: string; locale?: string };
    output: { userId: string; created: boolean };
  };
  "users.update": {
    input: { userId: string; email?: string; name?: string; locale?: string };
    output: { userId: string };
  };
  // Deplo only mints the link; the extension delivers it (email.send) or hands it over.
  "users.activation_link": {
    input: { userId: string; validDays?: number };
    output: { url: string; expiresAt: string };
  };
  "users.sso_link": {
    input: { userId: string; teamId: string };
    output: { url: string; expiresAt: string };
  };
  // Only for a user the extension provisioned, like users.update.
  "users.export": { input: { userId: string }; output: UserExport };
  // ceiling: the team Capabilities nobody in the team can exceed, the owner included.
  "teams.provision": {
    input: { name: string; ownerUserId: string; quota: Quota; ceiling: string[] };
    output: { teamId: string };
  };
  // Only a team the extension made; with from, renames only while the team still has that name.
  "teams.rename": {
    input: { teamId: string; name: string; from?: string };
    output: { renamed: boolean };
  };
  // CONFLICT, with the reason, when the team already uses more or its servers have no room.
  "teams.quota.write": { input: { teamId: string; quota: Quota }; output: { teamId: string } };
  "apps.provision_template": {
    input: {
      teamId: string;
      serverId: string;
      template: string;
      variant?: string;
      version?: string;
      name: string;
      limits: AppLimits;
      // A new Environment gives the App a network, and an outbound address, of its own.
      newEnvironment: boolean;
      domain?: string;
    };
    // url: the address Deplo computed for the App, known before the deploy ends.
    output: { appId: string; environmentId: string | null; jobId: string; url: string | null };
  };
  // CONFLICT, with the reason, when the App already uses more or its server has no room.
  "apps.limits.write": { input: { appId: string; limits: AppLimits }; output: { appId: string } };
  "jobs.read": { input: { jobId: string }; output: JobState };
  "services.read": {
    input: ServiceTarget;
    output: { state: ServiceState; deleteAfter: string | null };
  };
  "services.suspend": { input: ServiceTarget; output: { state: ServiceState } };
  "services.unsuspend": { input: ServiceTarget; output: { state: ServiceState } };
  // graceDays 0 deletes at once: the rollback of a half-made service.
  "services.terminate": {
    input: ServiceTarget & { graceDays?: number };
    output: { state: ServiceState; deleteAfter: string | null };
  };
  "services.cancel_termination": { input: ServiceTarget; output: { state: ServiceState } };
  // Apps and databases go to serverId, each address swapped for one of its kind there.
  // CONFLICT, with the reason, when serverId has no room or too few free addresses.
  // urls: each App's address once moved, since a generated domain names its server.
  "services.move": {
    input: ServiceTarget & { serverId: string };
    output: {
      jobId: string;
      addresses: { from: string; to: string }[];
      urls: { appId: string; url: string | null }[];
    };
  };
  // CONFLICT, with the reason, when no server has room, or that many free dedicated addresses.
  "placement.pick": {
    input: Resources & { dedicatedIps?: number };
    output: { serverId: string };
  };
  // An App holds one address: a new one replaces it, and a dedicated one it held returns to the pool.
  "ip.assign": {
    input: { target: ServiceTarget; kind: IpKind; serverId: string };
    // url: where an App answers through this address; null for a team.
    output: { address: string; url: string | null };
  };
  "ip.release": { input: { address: string }; output: { released: true } };
  "ip.pool.read": { input: Page & { serverId?: string; teamId?: string }; output: IpAddress[] };
  "ip.pool.write": {
    input: { address: string; pool: IpAddress["pool"] };
    output: IpAddress;
  };
  // Newest first, as far back as Deplo keeps assignments.
  "ip.history.read": {
    input: Page & { address?: string; teamId?: string };
    output: IpAssignment[];
  };
  "servers.capacity.read": { input: Record<string, never>; output: ServerCapacity[] };
  "usage.read": { input: ServiceTarget & { period: string }; output: Usage };
  // url finds an inbound abuse on a shared address (a phishing page); port an outbound one.
  "abuse.lookup": {
    input: { address: string; at: string; windowMinutes?: number; port?: number; url?: string };
    output: { matches: AbuseMatch[] };
  };
  "email.send": {
    input: { userId: string; subject: string; text: string };
    output: { accepted: true };
  };
  "setup.read": { input: Record<string, never>; output: SetupStep[] };
}

export type AnyAction = ActionName | InstanceActionName;
export type ActionInput<A extends AnyAction> = A extends keyof TypedActions
  ? TypedActions[A]["input"]
  : Record<string, unknown>;
export type ActionOutput<A extends AnyAction> = A extends keyof TypedActions
  ? TypedActions[A]["output"]
  : unknown;

// The query builder over the extension's own tables (db/schema.json).
export type Scalar = string | number | boolean | null;
export type Row = Record<string, Scalar>;
export interface Ops<V> {
  ne?: V;
  in?: V[];
  gt?: V;
  gte?: V;
  lt?: V;
  lte?: V;
  // Case-insensitive substring, for text columns.
  contains?: string;
}
export type Where<R extends Row> = { [K in keyof R]?: R[K] | Ops<R[K]> } & {
  or?: Where<R>[];
};
export interface Select<R extends Row> extends Page {
  where?: Where<R>;
  orderBy?: [keyof R & string, "asc" | "desc"][];
}
export type DbOp =
  | { op: "insert"; table: string; rows: Row[] }
  | { op: "update"; table: string; where: Where<Row>; set: Row }
  | { op: "delete"; table: string; where: Where<Row> };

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

// Every host call besides the actions, as the bridge carries it.
export interface HostCalls {
  "db.select": { input: { table: string } & Select<Row>; output: Row[] };
  "db.count": { input: { table: string; where?: Where<Row> }; output: { count: number } };
  "db.insert": { input: { table: string; rows: Row[] }; output: { count: number } };
  "db.update": { input: { table: string; where: Where<Row>; set: Row }; output: { count: number } };
  "db.delete": { input: { table: string; where: Where<Row> }; output: { count: number } };
  "db.batch": { input: { ops: DbOp[] }; output: { counts: number[] } };
  "settings.read": { input: Record<string, never>; output: Record<string, string | null> };
  "net.fetch": { input: FetchRequest; output: FetchResponse };
  "crypto.random": { input: { bytes: number }; output: { base64url: string } };
  "crypto.sha256": { input: { data: string }; output: { hex: string } };
  "crypto.hmac": { input: { key: string; data: string }; output: { hex: string } };
  "locale.messages": { input: { locale: string }; output: Record<string, string> };
  "instance.info": { input: Record<string, never>; output: InstanceInfo };
}

// Where this Deplo answers and what it is called (white-label), for links an extension writes.
export interface InstanceInfo {
  url: string;
  name: string;
  locale: string;
}
