import { DeploError } from "../../v1/errors.js";
// What the engine keeps beside Deplo, one table of JSON rows by kind.
export const no = (code, m) => {
    throw new DeploError(code, m);
};
export const now = () => new Date().toISOString();
export const ENGINE_DDL = `create table if not exists engine_records (
  kind text not null, id text not null, data text not null, primary key (kind, id))`;
export function records(sql) {
    return {
        async get(kind, id) {
            const r = await sql.query("select data from engine_records where kind = $1 and id = $2", [
                kind,
                id,
            ]);
            return r[0] ? JSON.parse(r[0].data) : null;
        },
        async put(kind, id, data) {
            await sql.query("insert into engine_records (kind, id, data) values ($1, $2, $3) on conflict (kind, id) do update set data = excluded.data", [kind, id, JSON.stringify(data)]);
        },
        async del(kind, id) {
            await sql.query("delete from engine_records where kind = $1 and id = $2", [kind, id]);
        },
        // Read and delete in one statement: a single-use record is used once even by two racing requests.
        async take(kind, id) {
            const r = await sql.query("delete from engine_records where kind = $1 and id = $2 returning data", [kind, id]);
            return r[0] ? JSON.parse(r[0].data) : null;
        },
        async entries(kind) {
            const r = await sql.query("select id, data from engine_records where kind = $1", [kind]);
            return r.map((x) => [x.id, JSON.parse(x.data)]);
        },
        async list(kind) {
            const r = await sql.query("select data from engine_records where kind = $1 order by id", [
                kind,
            ]);
            return r.map((x) => JSON.parse(x.data));
        },
    };
}
export const keyOf = (t) => ("appId" in t ? `app:${t.appId}` : `team:${t.teamId}`);
export const APP_FIELDS = "id slug name status serverId productionUrl projectId updatedAt latestDeployment { id status createdAt readyAt }";
export const limitsOf = (apps) => apps.reduce((s, a) => ({
    cpuMillis: s.cpuMillis + a.limits.cpuMillis,
    memoryMb: s.memoryMb + a.limits.memoryMb,
    diskGb: s.diskGb + a.limits.diskGb,
}), { cpuMillis: 0, memoryMb: 0, diskGb: 0 });
export const fits = (q, u) => u.cpuMillis <= q.cpuMillis && u.memoryMb <= q.memoryMb && u.diskGb <= q.diskGb;
export function toApp(a) {
    const status = {
        active: "running",
        idle: "stopped",
        building: "deploying",
        queued: "deploying",
        starting: "busy",
        stopping: "busy",
        restoring: "busy",
        error: "error",
    }[a.status] ?? "busy";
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
const DEPLOY_STATUS = {
    ready: "success",
    error: "failed",
    canceled: "cancelled",
};
// apps.read: the v1 App with its last deploy, in v1's own statuses.
export function toAppWithDeploy(a) {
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
