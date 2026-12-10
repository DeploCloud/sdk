import type { Sql } from "../../host/postgres.js";
import { DeploError, type ErrorCode } from "../../v1/errors.js";
import type {
  AppLimits,
  IpAddress,
  JobState,
  Quota,
  ServiceState,
  ServiceTarget,
} from "../../v1/types.js";

// What the engine keeps beside Deplo, one table of JSON rows by kind.

export const no = (code: ErrorCode, m: string): never => {
  throw new DeploError(code, m);
};
export const now = () => new Date().toISOString();

export const ENGINE_DDL = `create table if not exists engine_records (
  kind text not null, id text not null, data text not null, primary key (kind, id))`;

export function records(sql: Sql) {
  return {
    async get<T>(kind: string, id: string): Promise<T | null> {
      const r = await sql.query("select data from engine_records where kind = $1 and id = $2", [
        kind,
        id,
      ]);
      return r[0] ? (JSON.parse(r[0].data as string) as T) : null;
    },
    async put(kind: string, id: string, data: unknown): Promise<void> {
      await sql.query(
        "insert into engine_records (kind, id, data) values ($1, $2, $3) on conflict (kind, id) do update set data = excluded.data",
        [kind, id, JSON.stringify(data)],
      );
    },
    async del(kind: string, id: string): Promise<void> {
      await sql.query("delete from engine_records where kind = $1 and id = $2", [kind, id]);
    },
    // Read and delete in one statement: a single-use record is used once even by two racing requests.
    async take<T>(kind: string, id: string): Promise<T | null> {
      const r = await sql.query(
        "delete from engine_records where kind = $1 and id = $2 returning data",
        [kind, id],
      );
      return r[0] ? (JSON.parse(r[0].data as string) as T) : null;
    },
    async entries<T>(kind: string): Promise<[string, T][]> {
      const r = await sql.query("select id, data from engine_records where kind = $1", [kind]);
      return r.map((x) => [x.id as string, JSON.parse(x.data as string) as T]);
    },
    async list<T>(kind: string): Promise<T[]> {
      const r = await sql.query("select data from engine_records where kind = $1 order by id", [
        kind,
      ]);
      return r.map((x) => JSON.parse(x.data as string) as T);
    },
  };
}

export interface UserRec {
  userId: string;
  email: string;
  name: string;
  locale: string | null;
  createdAt: string;
  active: boolean;
}
export interface TeamRec {
  teamId: string;
  name: string;
  owner: string;
  quota: Quota;
  ceiling: string[];
}
export interface AppRec {
  appId: string;
  teamId: string;
  slug: string;
  serverId: string;
  limits: AppLimits;
}
export interface ServiceRec {
  key: string;
  state: ServiceState;
  deleteAfter: string | null;
}
export interface JobRec extends JobState {
  kind: "deploy" | "move";
  teamId: string;
  slugs: string[];
  serverId: string | null;
}
export interface IpRec {
  address: string;
  serverId: string;
  pool: IpAddress["pool"];
  assignedTo: { teamId: string; appId: string | null } | null;
  assignedAt: string | null;
}
export interface LinkRec {
  token: string;
  userId: string;
  expiresAt: string;
  usedAt: string | null;
}
export interface OutboxRec {
  id: string;
  at: string;
  to: string;
  subject: string;
  text: string;
}

export interface Server {
  id: string;
  name: string;
  ip: string | null;
  host: string | null;
  status: string;
  cpuCores: number | null;
  memoryMb: number | null;
  diskGb: number | null;
}
export interface DeploApp {
  id: string;
  slug: string;
  name: string;
  status: string;
  serverId: string | null;
  productionUrl: string | null;
  projectId: string | null;
  updatedAt: string | null;
  latestDeployment: {
    id: string;
    status: string;
    createdAt: string | null;
    readyAt: string | null;
  } | null;
}

export type Records = ReturnType<typeof records>;
type Usage = { cpuMillis: number; memoryMb: number; diskGb: number };

export const keyOf = (t: ServiceTarget) => ("appId" in t ? `app:${t.appId}` : `team:${t.teamId}`);
export const APP_FIELDS =
  "id slug name status serverId productionUrl projectId updatedAt latestDeployment { id status createdAt readyAt }";

export const limitsOf = (apps: AppRec[]): Usage =>
  apps.reduce(
    (s, a) => ({
      cpuMillis: s.cpuMillis + a.limits.cpuMillis,
      memoryMb: s.memoryMb + a.limits.memoryMb,
      diskGb: s.diskGb + a.limits.diskGb,
    }),
    { cpuMillis: 0, memoryMb: 0, diskGb: 0 },
  );
export const fits = (q: Quota, u: Usage) =>
  u.cpuMillis <= q.cpuMillis && u.memoryMb <= q.memoryMb && u.diskGb <= q.diskGb;

export function toApp(a: DeploApp) {
  const status =
    (
      {
        active: "running",
        idle: "stopped",
        building: "deploying",
        queued: "deploying",
        starting: "busy",
        stopping: "busy",
        restoring: "busy",
        error: "error",
      } as Record<string, string>
    )[a.status] ?? "busy";
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    status,
    url: a.productionUrl,
    projectId: a.projectId,
    updatedAt: a.updatedAt ?? now(),
  };
}

const DEPLOY_STATUS: Record<string, string> = {
  ready: "success",
  error: "failed",
  canceled: "cancelled",
};

// apps.read: the v1 App with its last deploy, in v1's own statuses.
export function toAppWithDeploy(a: DeploApp) {
  const d = a.latestDeployment;
  return {
    ...toApp(a),
    latestDeployment: d && {
      id: d.id,
      status: DEPLOY_STATUS[d.status] ?? d.status,
      createdAt: d.createdAt ?? now(),
      readyAt: d.readyAt,
    },
  };
}
