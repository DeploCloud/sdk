import type { ActionName, AppStatus, DeploClient } from "@deplocloud/sdk";

// Read-only actions the probe runs on its own; anything else runs only on an explicit call.
export const READS = [
  "apps.list",
  "apps.read",
  "logs.read",
  "domains.read",
  "apps.env.read",
  "databases.list",
  "databases.read",
  "backups.read",
  "metrics.read",
  "activity.read",
  "team.read",
  "members.read",
  "servers.read",
  "templates.list",
] as const satisfies readonly ActionName[];

// Left out of the manifest on purpose: the Judge must answer FORBIDDEN.
export const DENIED: ActionName = "servers.manage";

export interface Result {
  action: string;
  ok: boolean;
  ms: number;
  code?: string;
  problems?: string[];
  output?: unknown;
}

type Obj = Record<string, unknown>;
const STATUSES: AppStatus[] = ["running", "stopped", "deploying", "busy", "error"];
const DEPLOY_STATUSES = ["queued", "building", "success", "failed", "cancelled"];
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isIso = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const strOrNull = (v: unknown) => v === null || typeof v === "string";

function appProblems(a: unknown, at = "app"): string[] {
  if (!isObj(a)) return [`${at} is not an object`];
  const p: string[] = [];
  for (const k of ["id", "slug", "name"])
    if (typeof a[k] !== "string") p.push(`${at}.${k} is not a string`);
  if (!STATUSES.includes(a.status as AppStatus)) p.push(`${at}.status "${a.status}" is not v1`);
  if (!strOrNull(a.url)) p.push(`${at}.url is not a string or null`);
  if (!strOrNull(a.projectId)) p.push(`${at}.projectId is not a string or null`);
  if (!isIso(a.updatedAt)) p.push(`${at}.updatedAt is not an ISO date`);
  return p;
}

// The v1 contract of the typed actions (extension-sdk.md section 4), checked on what Deplo returns.
const CONTRACT: Partial<Record<ActionName, (out: unknown, input: Obj) => string[]>> = {
  "apps.list": (out, input) => {
    if (!Array.isArray(out)) return ["output is not an array"];
    const limit = typeof input.limit === "number" ? input.limit : 50;
    const p = out.flatMap((a, i) => appProblems(a, `[${i}]`));
    if (out.length > limit) p.push(`returned ${out.length} apps, limit was ${limit}`);
    return p;
  },
  "apps.read": (out) => {
    const p = appProblems(out);
    const d = isObj(out) ? out.latestDeployment : undefined;
    if (d === null) return p;
    if (!isObj(d)) return [...p, "latestDeployment is not an object or null"];
    if (typeof d.id !== "string") p.push("latestDeployment.id is not a string");
    if (!DEPLOY_STATUSES.includes(d.status as string))
      p.push(`latestDeployment.status "${d.status}" is not v1`);
    if (!isIso(d.createdAt)) p.push("latestDeployment.createdAt is not an ISO date");
    if (d.readyAt !== null && !isIso(d.readyAt))
      p.push("latestDeployment.readyAt is not ISO or null");
    return p;
  },
  "apps.restart": (out) => (isObj(out) && out.accepted === true ? [] : ["accepted is not true"]),
  "logs.read": (out, input) => {
    if (!isObj(out)) return ["output is not an object"];
    const p: string[] = [];
    const max = typeof input.lines === "number" ? input.lines : 200;
    if (typeof out.container !== "string") p.push("container is not a string");
    if (!Array.isArray(out.lines) || out.lines.some((l) => typeof l !== "string"))
      p.push("lines is not a string array");
    else if (out.lines.length > max) p.push(`returned ${out.lines.length} lines, asked ${max}`);
    if (typeof out.truncated !== "boolean") p.push("truncated is not a boolean");
    return p;
  },
};

export async function probe(deplo: DeploClient, action: ActionName, input: Obj): Promise<Result> {
  const start = Date.now();
  try {
    const output = await deplo.call(action, input as never);
    const problems = CONTRACT[action]?.(output, input) ?? [];
    const ms = Date.now() - start;
    return problems.length
      ? { action, ok: false, ms, problems, output }
      : { action, ok: true, ms, output };
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return {
      action,
      ok: false,
      ms: Date.now() - start,
      code: err.code ?? "THROWN",
      output: err.message,
    };
  }
}

// Every read with the first app as input, then the action the manifest leaves out.
export async function runAll(deplo: DeploClient): Promise<Result[]> {
  const list = await probe(deplo, "apps.list", { limit: 5 });
  const first = Array.isArray(list.output) ? (list.output[0] as Obj | undefined) : undefined;
  const appId = typeof first?.id === "string" ? first.id : undefined;
  const results = [list];
  for (const action of READS.slice(1)) {
    const input: Obj = action === "logs.read" ? { appId, lines: 20 } : { appId };
    results.push(await probe(deplo, action, appId ? input : {}));
  }
  const denied = await probe(deplo, DENIED, {});
  results.push({ ...denied, ok: denied.code === "FORBIDDEN" });
  return results;
}
