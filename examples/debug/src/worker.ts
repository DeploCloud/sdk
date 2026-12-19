// Calls every catalog action on resources the suite creates itself, then deletes them.
declare global {
  var __deplo: { call(action: string, input: object): Promise<unknown> };
}

export interface Check {
  action: string;
  ok: boolean;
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

const call = (action: string, input: object) => globalThis.__deplo.call(action, input);
const brief = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v).slice(0, 300));
const reason = (e: unknown) => {
  const code = (e as { code?: string }).code;
  const message = e instanceof Error ? e.message : String(e);
  return code && code !== message ? `${code}: ${message}` : message;
};

// Every key this extension writes to its own storage.
const REPORT = "report";
const LAST_RUN = "lastRun";
// The one table of db/schema.json.
const PROBES = "probes";

async function suite(trigger: string): Promise<Report> {
  const checks: Check[] = [];
  const startedAt = new Date().toISOString();
  // A falsy input means a resource it depends on was never created: recorded, never sent.
  const step = async (action: string, input: object | undefined | false): Promise<Created> => {
    if (!input) {
      checks.push({ action, ok: false, error: "skipped: a resource it needs was not created" });
      return undefined;
    }
    try {
      const value = await call(action, input);
      checks.push({ action, ok: true, value: brief(value) });
      return value as Created;
    } catch (e) {
      checks.push({ action, ok: false, error: reason(e) });
      return undefined;
    }
  };
  const page = { limit: 200, offset: 0 };
  const tag = `debug-${Date.now().toString(36)}`;

  // Reads, team-wide: values only, nothing is written.
  await step("apps.list", page); // v1 §4
  await step("team.read", {});
  await step("members.read", page);
  await step("servers.read", page);
  await step("databases.list", page);
  await step("domains.read", page);
  await step("backups.read", page);
  await step("activity.read", { limit: 50, offset: 0 });

  // shortcut: input not in the v1 contract yet, align when it is
  const folder = await step("folders.create", { name: `${tag}-folder` });
  await step("folders.organize", folder && { folderId: folder.id, name: `${tag}-folder-2` });
  const project = await step("projects.create", { name: `${tag}-project` });
  await step("projects.organize", project && { projectId: project.id, name: `${tag}-project-2` });
  const env = await step(
    "environments.manage",
    project && { op: "create", projectId: project.id, name: `${tag}-env` },
  );

  // shortcut: input not in the v1 contract yet, align when it is
  const app = await step(
    "apps.create",
    env && {
      name: `${tag}-app`,
      environmentId: env.id,
      source: { type: "image", image: "nginx:alpine" },
    },
  );
  const appId = app && { appId: app.id };
  await step("apps.read", appId); // v1 §4
  await step("apps.configure", appId && { ...appId, autoDeploy: false });
  await step("apps.move", appId && folder && { ...appId, folderId: folder.id });
  const first = await step("apps.deploy", appId);
  const second = await step("apps.redeploy", appId);
  await step("apps.deploy.cancel", appId && second && { ...appId, deploymentId: second.id });
  await step("apps.rollback", appId && first && { ...appId, deploymentId: first.id });
  await step("apps.stop", appId);
  await step("apps.start", appId);
  await step("apps.restart", appId); // v1 §4
  await step("logs.read", appId && { ...appId, lines: 50 }); // v1 §4
  await step("metrics.read", appId);
  await step("monitoring.manage", appId && { ...appId, enabled: true });
  await step("apps.console", appId && { ...appId, command: "echo debug" });
  await step("apps.previews.manage", appId && { ...appId, enabled: false });
  await step(
    "apps.crons.manage",
    appId && { ...appId, name: `${tag}-cron`, schedule: "0 0 * * *", command: "true" },
  );
  await step("apps.security.ignore", appId && { ...appId, package: `${tag}-package` });
  await step(
    "apps.basic_auth.write",
    appId && { ...appId, username: "debug", password: `${tag}-password` },
  );
  const key = "DEBUG_SECRET";
  await step("apps.env.write", appId && { ...appId, key, value: tag, secret: true });
  await step("apps.env.read", appId);
  await step("secrets.reveal", appId && { ...appId, key });
  await step("apps.env.delete", appId && { ...appId, key });
  const domain = await step("domains.write", appId && { ...appId, host: `${tag}.example.com` });
  await step("domains.delete", appId && domain && { ...appId, domainId: domain.id });

  // shortcut: input not in the v1 contract yet, align when it is
  const db = await step(
    "databases.create",
    env && { name: `${tag}-db`, environmentId: env.id, engine: "postgres" },
  );
  const databaseId = db && { databaseId: db.id };
  await step("databases.read", databaseId);
  await step("databases.configure", databaseId && { ...databaseId, name: `${tag}-db-2` });
  await step("databases.stop", databaseId);
  await step("databases.start", databaseId);
  await step("databases.restart", databaseId);
  await step("databases.console", databaseId && { ...databaseId, command: "SELECT 1" });
  await step("backups.schedule.write", databaseId && { ...databaseId, cron: "0 3 * * *" });
  const backup = await step("backups.run", databaseId);
  await step("backups.restore", databaseId && backup && { ...databaseId, backupId: backup.id });
  await step("backups.delete", backup && { backupId: backup.id });

  // shortcut: input not in the v1 contract yet, align when it is
  const channel = await step("notifications.manage", {
    op: "create",
    name: `${tag}-channel`,
    url: "https://example.com/debug",
  });
  await step("notifications.manage", channel && { op: "delete", channelId: channel.id });
  const registry = await step("registries.manage", {
    op: "create",
    name: `${tag}-registry`,
    host: "registry.example.com",
  });
  await step("registries.manage", registry && { op: "delete", registryId: registry.id });

  // Everything it created, newest first.
  await step("databases.delete", databaseId);
  await step("apps.delete", appId);
  await step("environments.manage", env && { op: "delete", environmentId: env.id });
  await step("projects.delete", project && { projectId: project.id });
  await step("folders.delete", folder && { folderId: folder.id });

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
    checks.push({ action: "storage.write", ok: false, error: `saving the report: ${reason(e)}` });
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
