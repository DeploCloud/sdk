// Calls every catalog action on resources the suite creates itself, then deletes them.
import type { WriteAction, WriteInput, WriteOutputs } from "@deplocloud/sdk/manifest";

declare global {
  var __deplo: { call(action: string, input: object): Promise<unknown> };
}

/** skipped: a step it needs failed. unavailable: Deplo does not run the action yet. */
export type State = "ok" | "skipped" | "unavailable" | "error";

export interface Check {
  action: string;
  state: State;
  error?: string;
  value?: string;
}

export interface Report {
  trigger: string;
  startedAt: string;
  finishedAt: string;
  checks: Check[];
}

type Created = { id: string } | undefined;
// How to delete one thing the suite created, kept until it is gone.
type Leftover = { name: string; action: string; input: Record<string, unknown> };

let made = 0;
const call = (action: string, input: object) => {
  made++;
  return globalThis.__deplo.call(action, input);
};
const brief = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v).slice(0, 300));
const codeOf = (e: unknown) => (e as { code?: string }).code;
const reason = (e: unknown) => {
  const code = codeOf(e);
  const message = e instanceof Error ? e.message : String(e);
  return code && code !== message ? `${code}: ${message}` : message;
};

// Every key this extension writes to its own storage.
const REPORT = "report";
const LAST_RUN = "lastRun";
const LEFTOVERS = "leftovers";
// Deplo stops a run at 10 s and at its 101st call: the wait for a deploy keeps inside both,
// leaving the calls the suite makes after it.
const WAIT_MS = 7_000;
const CALLS = 100;
const AFTER_WAIT = 29;
// The one table of db/schema.json.
const PROBES = "probes";

async function suite(trigger: string): Promise<Report> {
  const checks: Check[] = [];
  const startedAt = new Date().toISOString();
  // A falsy input means a resource it depends on was never created: recorded, never sent.
  // `refused` is the code Deplo answers by design here: that refusal is the expected result.
  const step = async (
    action: string,
    input: object | undefined | false,
    refused?: string,
  ): Promise<Created> => {
    if (!input) {
      checks.push({ action, state: "skipped", error: "a resource it needs was not created" });
      return undefined;
    }
    try {
      const value = await call(action, input);
      checks.push({ action, state: "ok", value: brief(value) });
      return value as Created;
    } catch (e) {
      if (refused && codeOf(e) === refused) {
        checks.push({ action, state: "ok", value: `expected refusal: ${reason(e)}` });
        return undefined;
      }
      const state = codeOf(e) === "UNAVAILABLE" ? "unavailable" : "error";
      checks.push({ action, state, error: reason(e) });
      return undefined;
    }
  };
  // A deploy runs behind its answer: re-read until running, within what is left of the run.
  const waitRunning = async (input: { appId: string } | undefined | false) => {
    if (!input) return step("apps.read", input);
    let status = "unknown";
    let reads = 0;
    while (made < CALLS - AFTER_WAIT && Date.now() - started < WAIT_MS) {
      reads++;
      try {
        status = ((await call("apps.read", input)) as { status?: string }).status ?? "unknown";
      } catch (e) {
        checks.push({ action: "apps.read", state: "error", error: reason(e) });
        return;
      }
      if (status === "running" || status === "error") break;
    }
    const waited = `${status} after ${reads} reads in ${Date.now() - started} ms of the run`;
    if (status === "running") checks.push({ action: "apps.read", state: "ok", value: waited });
    else if (status === "error")
      checks.push({ action: "apps.read", state: "error", error: waited });
    // The run's time ran out before the deploy: what follows may fail for that reason alone.
    else checks.push({ action: "apps.read", state: "skipped", error: `still ${waited}` });
  };
  const write = <A extends WriteAction>(action: A, input: WriteInput<A> | undefined | false) =>
    step(action, input) as Promise<Extract<WriteOutputs[A], object> | undefined>;
  const started = Date.now();
  made = 0;
  const page = { limit: 200, offset: 0 };
  const tag = `debug-${Date.now().toString(36)}`;

  // An interrupted run left these behind: only what the suite itself recorded, never anything else.
  const left = ((await call("storage.read", { key: LEFTOVERS })) as Leftover[] | null) ?? [];
  const kept: Leftover[] = [];
  for (const l of [...left].reverse()) {
    try {
      await call(l.action, l.input);
      checks.push({ action: l.action, state: "ok", value: `leftover ${l.name} deleted` });
    } catch (e) {
      if (codeOf(e) === "NOT_FOUND") continue;
      kept.push(l);
      checks.push({ action: l.action, state: "error", error: `leftover ${l.name}: ${reason(e)}` });
    }
  }
  const leftovers = new Map<string, Leftover>(
    kept.reverse().map((l) => [JSON.stringify(l.input), l]),
  );
  const save = () => call("storage.write", { key: LEFTOVERS, value: [...leftovers.values()] });
  if (left.length) await save();
  // Recorded as soon as it exists, so a run cut short still finds it next time.
  const keep = async (name: string, action: string, input: object | undefined | false) => {
    if (!input) return;
    leftovers.set(JSON.stringify(input), { name, action, input: { ...input } });
    await save();
  };
  const remove = async (action: string, input: object | undefined | false) => {
    const before = checks.length;
    await step(action, input);
    if (input && checks[before]?.state === "ok") leftovers.delete(JSON.stringify(input));
  };

  // Reads, team-wide: values only, nothing is written.
  await step("apps.list", page); // v1 §4
  await step("team.read", {});
  await step("members.read", page);
  await step("servers.read", page);
  await step("databases.list", page);
  await step("domains.read", page);
  await step("backups.read", page);
  await step("activity.read", { limit: 50, offset: 0 });

  // Created first, so the smallest engine Deplo offers provisions while the rest runs.
  const db = await write("databases.create", { name: `${tag}-db`, type: "redis", version: "7" });
  await keep(`${tag}-db`, "databases.delete", db && { databaseId: db.id });

  // Organization: the inputs of Deplo's MCP tools, typed by the SDK's writeInputs.
  const folder = await write("folders.create", { name: `${tag}-folder` });
  const folderId = folder && { id: folder.id };
  await keep(`${tag}-folder`, "folders.delete", folderId);
  await write("folders.organize", folderId && { ...folderId, name: `${tag}-folder-2` });
  const project = await write("projects.create", { name: `${tag}-project` });
  const projectId = project && { id: project.id };
  await keep(`${tag}-project`, "projects.delete", projectId);
  await write("projects.organize", projectId && { ...projectId, name: `${tag}-project-2` });
  const env = await write(
    "environments.manage",
    project && { op: "create", projectId: project.id, name: `${tag}-env` },
  );
  const envDelete = env && { op: "delete" as const, id: env.id };
  await keep(`${tag}-env`, "environments.manage", envDelete);
  await write("environments.manage", env && { op: "update", id: env.id, branch: "debug" });

  // App lifecycle: an image, deployed and driven through every state, deleted at the end.
  const app = await write(
    "apps.create",
    env && {
      name: `${tag}-app`,
      source: "DOCKER_IMAGE",
      dockerImage: "nginx:alpine",
      environmentId: env.id,
    },
  );
  const appId = app && { appId: app.id };
  await keep(`${tag}-app`, "apps.delete", appId);
  await step("apps.read", appId); // v1 §4
  await write("apps.configure", appId && { ...appId, autoDeploy: false });
  await write("apps.move", appId && folder && { ...appId, folderId: folder.id });

  // Routing changes wait for a deploy in flight: domains and basic auth go before the first one.
  const domain = await write(
    "domains.write",
    appId && { op: "add", ...appId, name: `${tag}.example.com` },
  );
  const domainId = domain && { id: domain.id };
  await write("domains.write", domainId && { op: "update", ...domainId, securityHeaders: false });
  await write("domains.write", domainId && { op: "verify", ...domainId });
  await write("domains.delete", domainId);
  const login = await write(
    "apps.basic_auth.write",
    appId && { op: "add", ...appId, username: "debug", password: `Debug-${tag}-9` },
  );
  await write(
    "apps.basic_auth.write",
    login && { op: "update", id: login.id, password: `Debug-${tag}-8` },
  );
  await write("apps.basic_auth.write", login && { op: "remove", id: login.id });

  const first = await write("apps.deploy", appId);
  // What needs no running container, while the deploy builds.
  const key = "DEBUG_SECRET";
  const secret = await write("apps.env.write", appId && { op: "set", ...appId, key, value: tag });
  const secretId = secret && "id" in secret ? { id: secret.id } : undefined;
  await write("apps.env.write", secretId && { op: "note", ...secretId, note: "debug suite" });
  await write("apps.env.write", appId && { op: "import", ...appId, blob: "DEBUG_PLAIN=1" });
  await step("apps.env.read", appId);
  await step("secrets.reveal", appId && { ...appId, key });
  await write("apps.env.delete", secretId);
  const job = await write(
    "apps.crons.manage",
    appId && {
      op: "create",
      ...appId,
      name: `${tag}-cron`,
      schedule: "0 0 * * *",
      command: "sleep 30",
    },
  );
  const jobId = job && "id" in job ? { id: job.id } : undefined;
  await write("apps.crons.manage", jobId && { op: "update", ...jobId, schedule: "0 1 * * *" });
  await write("apps.crons.manage", appId && { op: "switch", ...appId, enabled: true });
  await write("apps.previews.manage", appId && { op: "settings", ...appId, enabled: false });
  const vuln = appId && { ...appId, vulnIds: [`${tag}-advisory`] };
  await write("apps.security.ignore", vuln && { op: "ignore", ...vuln, days: 30 });
  await write("apps.security.ignore", vuln && { op: "unignore", ...vuln });
  await step("monitoring.manage", { enabled: true });

  // The database's lifecycle runs behind its answers while the deploy is awaited below.
  const databaseId = db && { databaseId: db.id };
  await step("databases.read", databaseId);
  await write("databases.configure", databaseId && { ...databaseId, name: `${tag}-db-2` });
  await write("databases.console", databaseId && { ...databaseId, command: "redis-cli ping" });
  await write("databases.stop", databaseId);
  await write("databases.start", databaseId);
  await write("databases.restart", databaseId);
  // An extension never creates a backup destination (manage_backup_destinations is never granted).
  const noDestination = "needs a backup destination, which an extension cannot create";
  for (const action of [
    "backups.schedule.write",
    "backups.run",
    "backups.restore",
    "backups.delete",
  ])
    checks.push({ action, state: "skipped", error: noDestination });

  // shortcut: input not in the v1 contract yet, align when it is
  const channel = await step("notifications.manage", {
    op: "create",
    name: `${tag}-channel`,
    url: "https://example.com/debug",
  });
  const channelDelete = channel && { op: "delete", channelId: channel.id };
  await keep(`${tag}-channel`, "notifications.manage", channelDelete);
  await remove("notifications.manage", channelDelete);
  const registry = await step("registries.manage", {
    op: "create",
    name: `${tag}-registry`,
    host: "registry.example.com",
  });
  const registryDelete = registry && { op: "delete", registryId: registry.id };
  await keep(`${tag}-registry`, "registries.manage", registryDelete);
  await remove("registries.manage", registryDelete);

  await waitRunning(appId);
  await step("logs.read", appId && { ...appId, lines: 50 }); // v1 §4
  await step("metrics.read", appId);
  // A person turns an app's console on: a suite's own app answers that it is off.
  await step("apps.console", appId && { ...appId, command: "echo debug" }, "BAD_INPUT");
  const run = await write("apps.crons.manage", jobId && { op: "run", ...jobId });
  const runId = run && "runId" in run ? { id: run.runId } : undefined;
  // A run can be over before its cancel (no container yet): Deplo answers BAD_INPUT, already finished.
  await step("apps.crons.manage", runId && { op: "cancel", ...runId }, "BAD_INPUT");
  await write("apps.crons.manage", jobId && { op: "delete", ...jobId });
  const second = await write("apps.redeploy", appId);
  await write("apps.deploy.cancel", second && { id: second.deploymentId });
  // Deplo rolls back only an app it builds: an image app answers BAD_INPUT.
  await step("apps.rollback", first && { deploymentId: first.deploymentId }, "BAD_INPUT");
  await write("apps.stop", appId);
  await write("apps.start", appId);
  await write("apps.restart", appId); // v1 §4

  // Everything it created, newest first; the database last, once its lifecycle above is done.
  await remove("apps.delete", appId);
  await remove("environments.manage", envDelete);
  await remove("projects.delete", projectId);
  await remove("folders.delete", folderId);
  await remove("databases.delete", databaseId);
  await save();

  // shortcut: extension-only calls are not in the v1 contract yet, align when they are
  await step("settings.read", {});
  await step("storage.write", { key: "probe", value: tag });
  await step("storage.read", { key: "probe" });
  const probe = { table: PROBES, where: { id: tag } };
  await step("storage.insert", {
    table: PROBES,
    rows: [{ id: tag, attempts: 1, bytes: 0, ok: false, score: 0.5, note: null }],
  });
  await step("storage.select", {
    table: PROBES,
    where: { id: tag, attempts: { gte: 1 } },
    orderBy: [{ column: "created_at", direction: "desc" }],
    limit: 1,
  });
  await step("storage.update", { ...probe, set: { ok: true, attempts: 2 } });
  await step("storage.delete", probe);
  await step("net.fetch", { url: "https://example.com/", method: "GET" });
  await step("net.fetch.configurable", { setting: "webhookTarget", method: "POST", body: tag });
  await step("ui.toast", { message: "Debug suite finished" });

  const report = { trigger, startedAt, finishedAt: new Date().toISOString(), checks };
  // A report that cannot be saved is still returned, with the failure in it.
  try {
    await call("storage.write", { key: REPORT, value: report });
  } catch (e) {
    checks.push({
      action: "storage.write",
      state: "error",
      error: `saving the report: ${reason(e)}`,
    });
  }
  return report;
}

const report = () => call("storage.read", { key: REPORT });

// The suite deploys, which fires deployment.succeeded again: one event run an hour at most.
async function onDeployment(): Promise<Report | undefined> {
  const last = (await call("storage.read", { key: LAST_RUN })) as number | null;
  if (last && Date.now() - last < 3_600_000) return undefined;
  await call("storage.write", { key: LAST_RUN, value: Date.now() });
  return suite("event");
}

// shortcut: handler shape not in the v1 contract yet (defineWorker), align when it is
export const functions = {
  "debug.report": report,
  "debug.run": () => suite("ui"),
  "debug.inspect_app": (input: { appId: string }) => call("apps.read", { appId: input.appId }),
  "debug.ping": () => ({ pong: true, at: new Date().toISOString() }),
};
export const schedules = { suite: () => suite("cron") };
export const events = { "deployment.succeeded": onDeployment };
