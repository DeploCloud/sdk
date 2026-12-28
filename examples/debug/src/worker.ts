// Calls every catalog action on resources the suite creates itself, then deletes them.
import type {
  EventPayload,
  HostCall,
  HostCallInput,
  Registry,
  WebhookRequest,
  WriteAction,
  WriteInput,
  WriteOutputs,
} from "@deplocloud/sdk/manifest";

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
  /** null while stages are left to run. */
  finishedAt: string | null;
  checks: Check[];
}

type Created = { id: string } | undefined;
// How to delete one thing the suite created, kept until it is gone.
type Leftover = { name: string; action: string; input: Record<string, unknown> };
/** What one stage leaves to the next: each runs in a fresh VM. */
interface Progress {
  stage: number;
  tries: number;
  tag: string;
  ids: Record<string, string>;
}

const call = (action: string, input: object) => globalThis.__deplo.call(action, input);
const brief = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v).slice(0, 300));
const codeOf = (e: unknown) => (e as { code?: string }).code;
const reason = (e: unknown) => {
  const code = codeOf(e);
  const message = e instanceof Error ? e.message : String(e);
  return code && code !== message ? `${code}: ${message}` : message;
};

// Every key this extension writes to its own storage.
const REPORT = "report";
const PROGRESS = "progress";
const LEFTOVERS = "leftovers";
// Deplo stops a run at 10 s: a stage waits for a deploy this long, and the next call goes on waiting.
const WAIT_MS = 5_000;
const WAIT_TRIES = 12;
// A read answers in a few milliseconds and there is no timer: this keeps a wait inside the 100 calls.
const WAIT_READS = 60;
// Events keep arriving after a suite ends: the report stops growing here.
const MAX_CHECKS = 300;
// The one table of db/schema.json.
const PROBES = "probes";

class Suite {
  readonly started = Date.now();
  constructor(
    readonly report: Report,
    readonly progress: Progress,
    private leftovers: Leftover[],
  ) {}

  get ids() {
    return this.progress.ids;
  }
  note(check: Check) {
    this.report.checks.push(check);
  }

  // A falsy input means a resource it depends on was never created: recorded, never sent.
  // `refused` is the code Deplo answers by design here: that refusal is the expected result.
  async step(action: string, input: object | undefined | false, refused?: string) {
    if (!input) {
      this.note({ action, state: "skipped", error: "a resource it needs was not created" });
      return undefined;
    }
    try {
      const value = await call(action, input);
      this.note({ action, state: "ok", value: brief(value) });
      return value as Created;
    } catch (e) {
      if (refused && codeOf(e) === refused)
        this.note({ action, state: "ok", value: `expected refusal: ${reason(e)}` });
      else
        this.note({
          action,
          state: codeOf(e) === "UNAVAILABLE" ? "unavailable" : "error",
          error: reason(e),
        });
      return undefined;
    }
  }

  write<A extends WriteAction>(action: A, input: WriteInput<A> | undefined | false) {
    return this.step(action, input) as Promise<Extract<WriteOutputs[A], object> | undefined>;
  }
  host<C extends HostCall>(action: C, input: HostCallInput<C>) {
    return this.step(action, input) as Promise<unknown>;
  }

  /** Draws in a slot on one of its own resources: the drawing goes away with it. */
  draw(
    slot: HostCallInput<"ui.slot">["slot"],
    on: Partial<HostCallInput<"ui.slot">> | undefined,
    more: Pick<HostCallInput<"ui.slot">, "rows" | "points"> = {},
  ) {
    const badge = { label: "Debug", tone: "success" } as const;
    return this.step("ui.slot", on && { slot, badge, ...on, ...more });
  }

  /** Remembers an id for the next stages and how to delete it: a run cut short still finds it. */
  async keep(key: string, id: string | undefined, action: string, input: (id: string) => object) {
    if (!id) return;
    this.ids[key] = id;
    this.leftovers.push({
      name: `${this.progress.tag}-${key}`,
      action,
      input: input(id) as Record<string, unknown>,
    });
    await this.save();
  }

  /** Deletes what the suite recorded, newest first; what cannot go now is kept for the next run. */
  async clean(only: (l: Leftover) => boolean, before: string) {
    const kept: Leftover[] = [];
    for (const l of [...this.leftovers].reverse()) {
      if (!only(l)) {
        kept.push(l);
        continue;
      }
      try {
        const value = await call(l.action, l.input);
        this.note({
          action: l.action,
          state: "ok",
          value: before ? `${before} ${l.name} deleted` : brief(value),
        });
      } catch (e) {
        if (codeOf(e) === "NOT_FOUND") continue;
        kept.push(l);
        this.note({ action: l.action, state: "error", error: `${l.name}: ${reason(e)}` });
      }
    }
    this.leftovers = kept.reverse();
    await this.save();
  }
  save() {
    return call("storage.write", { key: LEFTOVERS, value: this.leftovers });
  }
}

const app = (s: Suite) => (s.ids.app ? { appId: s.ids.app } : undefined);
const database = (s: Suite) => (s.ids.db ? { databaseId: s.ids.db } : undefined);

/** Reads, storage, settings and the way out: nothing of Deplo is written. */
async function reads(s: Suite) {
  await s.clean(() => true, "leftover");
  const page = { limit: 200, offset: 0 };
  for (const action of ["apps.list", "members.read", "servers.read", "databases.list"])
    await s.step(action, page);
  await s.step("team.read", {});
  await s.step("domains.read", page);
  await s.step("backups.read", page);
  await s.step("activity.read", { limit: 50, offset: 0 });

  const id = s.progress.tag;
  await s.step("storage.write", { key: "probe", value: id });
  await s.step("storage.read", { key: "probe" });
  const probe = { table: PROBES, where: { id } };
  await s.step("storage.insert", {
    table: PROBES,
    rows: [{ id, attempts: 1, bytes: 0, ok: false, score: 0.5, note: null }],
  });
  await s.step("storage.select", {
    table: PROBES,
    where: { id, attempts: { gte: 1 } },
    orderBy: [{ column: "created_at", direction: "desc" }],
    limit: 1,
  });
  await s.step("storage.update", { ...probe, set: { ok: true, attempts: 2 } });
  await s.step("storage.delete", probe);

  await s.host("settings.read", { name: "greeting" });
  await s.host("net.fetch", { url: "https://example.com/" });
  const target = (await call("settings.read", { name: "webhookTarget" })) as string | null;
  const token = (await call("settings.read", { name: "apiToken" })) as string | null;
  if (target)
    await s.host("net.fetch", {
      url: target,
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ suite: id }),
    });
  else s.note({ action: "net.fetch", state: "skipped", error: "webhookTarget is not set" });
}

/** The resources the rest works on, and what needs no running container. */
async function create(s: Suite) {
  const { tag } = s.progress;
  // Created first, so the smallest engine Deplo offers provisions while the rest runs.
  const db = await s.write("databases.create", { name: `${tag}-db`, type: "redis", version: "7" });
  await s.keep("db", db?.id, "databases.delete", (databaseId) => ({ databaseId }));

  const folder = await s.write("folders.create", { name: `${tag}-folder` });
  await s.keep("folder", folder?.id, "folders.delete", (id) => ({ id }));
  await s.write("folders.organize", folder && { id: folder.id, name: `${tag}-folder-2` });
  const project = await s.write("projects.create", { name: `${tag}-project` });
  await s.keep("project", project?.id, "projects.delete", (id) => ({ id }));
  await s.write("projects.organize", project && { id: project.id, name: `${tag}-project-2` });
  const env = await s.write(
    "environments.manage",
    project && { op: "create", projectId: project.id, name: `${tag}-env` },
  );
  await s.keep("env", env?.id, "environments.manage", (id) => ({ op: "delete", id }));
  await s.write("environments.manage", env && { op: "update", id: env.id, branch: "debug" });

  const made = await s.write(
    "apps.create",
    env && {
      name: `${tag}-app`,
      source: "DOCKER_IMAGE",
      dockerImage: "nginx:alpine",
      environmentId: env.id,
    },
  );
  await s.keep("app", made?.id, "apps.delete", (appId) => ({ appId }));
  const appId = app(s);
  await s.step("apps.read", appId);
  await s.write("apps.configure", appId && { ...appId, autoDeploy: false });
  await s.write("apps.move", appId && folder && { ...appId, folderId: folder.id });

  // Routing changes wait for a deploy in flight: domains and basic auth go before the first one.
  const domain = await s.write(
    "domains.write",
    appId && { op: "add", ...appId, name: `${tag}.example.com` },
  );
  const domainId = domain && { id: domain.id };
  await s.write("domains.write", domainId && { op: "update", ...domainId, securityHeaders: false });
  await s.write("domains.write", domainId && { op: "verify", ...domainId });
  await s.draw("domain.badge", domain && { domainId: domain.id });
  await s.write("domains.delete", domainId);
  const password = `Debug-${tag}-9`;
  const login = await s.write(
    "apps.basic_auth.write",
    appId && { op: "add", ...appId, username: "debug", password },
  );
  await s.write("apps.basic_auth.write", login && { op: "update", id: login.id, password });
  await s.write("apps.basic_auth.write", login && { op: "remove", id: login.id });

  const deploy = await s.write("apps.deploy", appId);
  if (deploy) s.ids.deployment = deploy.deploymentId;
}

/** What an app holds besides its container, while the deploy builds. */
async function configure(s: Suite) {
  const { tag } = s.progress;
  const appId = app(s);
  const key = "DEBUG_SECRET";
  const secret = await s.write("apps.env.write", appId && { op: "set", ...appId, key, value: tag });
  const secretId = secret && "id" in secret ? { id: secret.id } : undefined;
  await s.write("apps.env.write", secretId && { op: "note", ...secretId, note: "debug suite" });
  await s.write("apps.env.write", appId && { op: "import", ...appId, blob: "DEBUG_PLAIN=1" });
  await s.step("apps.env.read", appId);
  await s.write("apps.env.delete", secretId);
  const job = await s.write(
    "apps.crons.manage",
    appId && {
      op: "create",
      ...appId,
      name: `${tag}-cron`,
      schedule: "0 0 * * *",
      command: "sleep 30",
    },
  );
  if (job && "id" in job) s.ids.job = job.id;
  const jobId = s.ids.job ? { id: s.ids.job } : undefined;
  await s.write("apps.crons.manage", jobId && { op: "update", ...jobId, schedule: "0 1 * * *" });
  await s.write("apps.crons.manage", appId && { op: "switch", ...appId, enabled: true });
  await s.write("apps.previews.manage", appId && { op: "settings", ...appId, enabled: false });
  const vuln = appId && { ...appId, vulnIds: [`${tag}-advisory`] };
  await s.write("apps.security.ignore", vuln && { op: "ignore", ...vuln, days: 30 });
  await s.write("apps.security.ignore", vuln && { op: "unignore", ...vuln });
  // One switch for the whole panel: written back as it was found.
  const saving = await s.write("monitoring.manage", { op: "read" });
  await s.write("monitoring.manage", saving && { op: "switch", enabled: saving.saveMetrics });
  await s.draw("app.sidebar", appId);
  await s.draw("app.badge", appId);
  const at = Date.now();
  const points = [3, 5, 4, 8, 6].map((value, i) => ({ at: at - (4 - i) * 60_000, value }));
  await s.draw("app.monitoring", appId, { points });
  const deployment = s.ids.deployment ? { deploymentId: s.ids.deployment } : undefined;
  const rows = [{ label: "Suite", value: tag }];
  await s.draw("deployment.badge", deployment);
  await s.draw("deployment.details", deployment, { rows });
  await s.draw("database.details", database(s), { rows });

  const channel = await s.write("notifications.manage", {
    op: "create",
    kind: "webhook",
    name: `${tag}-channel`,
    enabled: false,
    url: "https://example.com/debug",
    events: ["deployment.failed"],
  });
  const channelId = channel && "id" in channel ? channel.id : undefined;
  await s.keep("channel", channelId, "notifications.manage", (id) => ({ op: "delete", id }));
  await s.write("notifications.manage", { op: "list" });
  await s.write("registries.manage", {
    op: "add",
    name: `${tag}-registry`,
    type: "generic",
    registryUrl: "registry.example.com",
    username: "debug",
    password: tag,
  });
  // Deplo answers a new login with null: its id is in the list.
  const logins = (await s.write("registries.manage", { op: "list" })) as Registry[] | undefined;
  const mine = Array.isArray(logins) ? logins.find((r) => r.name === `${tag}-registry`) : undefined;
  await s.keep("registry", mine?.id, "registries.manage", (id) => ({ op: "delete", id }));
}

/** Waits for the deploy, over more than one call if it takes longer than one: true once it is over. */
async function running(s: Suite): Promise<boolean> {
  const appId = app(s);
  if (!appId) {
    await s.step("apps.read", undefined);
    return true;
  }
  let status = "unknown";
  for (let i = 0; i < WAIT_READS && Date.now() - s.started < WAIT_MS; i++) {
    try {
      status = ((await call("apps.read", appId)) as { status?: string }).status ?? "unknown";
    } catch (e) {
      s.note({ action: "apps.read", state: "error", error: reason(e) });
      return true;
    }
    if (status === "running" || status === "error") break;
  }
  const over = status === "running" || status === "error";
  if (!over && s.progress.tries + 1 < WAIT_TRIES) return false;
  s.note(
    status === "running"
      ? { action: "apps.read", state: "ok", value: status }
      : { action: "apps.read", state: "error", error: `still ${status} after the deploy` },
  );
  return true;
}

/** What needs the running container, and the database's own lifecycle. */
async function drive(s: Suite) {
  const appId = app(s);
  await s.step("logs.read", appId && { ...appId, lines: 50 });
  await s.step("metrics.read", appId);
  // A person turns an app's console on: a suite's own app answers that it is off.
  await s.step("apps.console", appId && { ...appId, command: "echo debug" }, "BAD_INPUT");
  const jobId = s.ids.job ? { id: s.ids.job } : undefined;
  const run = await s.write("apps.crons.manage", jobId && { op: "run", ...jobId });
  const runId = run && "runId" in run ? { id: run.runId } : undefined;
  // A run can be over before its cancel (no container yet): Deplo answers BAD_INPUT, already finished.
  await s.step("apps.crons.manage", runId && { op: "cancel", ...runId }, "BAD_INPUT");
  await s.write("apps.crons.manage", jobId && { op: "delete", ...jobId });
  const second = await s.write("apps.redeploy", appId);
  await s.write("apps.deploy.cancel", second && { id: second.deploymentId });
  // Deplo rolls back only an app it builds: an image app answers BAD_INPUT.
  const first = s.ids.deployment ? { deploymentId: s.ids.deployment } : undefined;
  await s.step("apps.rollback", first, "BAD_INPUT");

  const databaseId = database(s);
  await s.step("databases.read", databaseId);
  await s.write(
    "databases.configure",
    databaseId && { ...databaseId, name: `${s.progress.tag}-db-2` },
  );
  await s.write("databases.console", databaseId && { ...databaseId, command: "redis-cli ping" });
  await s.write("databases.stop", databaseId);
  await s.write("databases.start", databaseId);
  await s.write("databases.restart", databaseId);
  // An extension never creates a backup destination (manage_backup_destinations is never granted).
  const noDestination = "needs a backup destination, which an extension cannot create";
  for (const action of [
    "backups.schedule.write",
    "backups.run",
    "backups.restore",
    "backups.delete",
  ])
    s.note({ action, state: "skipped", error: noDestination });

  await s.write("apps.stop", appId);
  await s.write("apps.start", appId);
  await s.write("apps.restart", appId);
}

/** Everything it created, newest first. */
async function remove(s: Suite) {
  await s.clean(() => true, "");
  // Nobody is there to read a toast unless a click ran this.
  if (s.report.trigger === "ui")
    await s.host("ui.toast", { message: "Debug suite finished", kind: "success" });
}

const STAGES: ((s: Suite) => Promise<unknown>)[] = [
  reads,
  create,
  configure,
  running,
  drive,
  remove,
];

const saved = <T>(key: string) => call("storage.read", { key }) as Promise<T | null>;

/** Runs one stage: a new suite with `fresh`, else the one left open. The page calls until it is finished. */
async function next(trigger: string, fresh: boolean): Promise<Report> {
  const now = new Date();
  const progress = fresh ? null : await saved<Progress>(PROGRESS);
  const open = progress && (await saved<Report>(REPORT));
  const suite = new Suite(
    open || { trigger, startedAt: now.toISOString(), finishedAt: null, checks: [] },
    (open && progress) || {
      stage: 0,
      tries: 0,
      tag: `debug-${now.getTime().toString(36)}`,
      ids: {},
    },
    (await saved<Leftover[]>(LEFTOVERS)) ?? [],
  );
  const p = suite.progress;
  const done = (await STAGES[p.stage]?.(suite)) !== false;
  p.stage += done ? 1 : 0;
  p.tries = done ? 0 : p.tries + 1;
  const over = p.stage >= STAGES.length;
  if (over) suite.report.finishedAt = new Date().toISOString();
  // A report that cannot be saved is still returned, with the failure in it.
  try {
    await call("storage.write", { key: REPORT, value: suite.report });
    await call("storage.write", { key: PROGRESS, value: over ? null : p });
  } catch (e) {
    suite.report.finishedAt ??= new Date().toISOString();
    suite.note({
      action: "storage.write",
      state: "error",
      error: `saving the report: ${reason(e)}`,
    });
  }
  return suite.report;
}

// Deplo runs an extension's executions one at a time, so nothing else writes the report meanwhile.
async function received(action: string, value: string) {
  const report = await saved<Report>(REPORT);
  if (!report || report.checks.length >= MAX_CHECKS) return;
  report.checks.push({ action, state: "ok", value });
  await call("storage.write", { key: REPORT, value: report });
}

/** Every minute of one hour of the night: starts a suite once a day, then runs a stage at a time. */
async function nightly(): Promise<Report | undefined> {
  const report = await saved<Report>(REPORT);
  const today = new Date().toISOString().slice(0, 10);
  if (report?.trigger === "cron" && report.startedAt.startsWith(today))
    return report.finishedAt ? undefined : next("cron", false);
  // A person's suite is still open: it ends first.
  if (report && !report.finishedAt && Date.now() - Date.parse(report.startedAt) < 600_000)
    return undefined;
  return next("cron", true);
}

export const functions = {
  "debug.report": () => saved<Report>(REPORT),
  "debug.run": (input: { fresh?: boolean }) => next("ui", input.fresh === true),
  "debug.inspect_app": (input: { appId: string }) => call("apps.read", { appId: input.appId }),
  "debug.ping": async () => {
    await call("ui.toast", { message: "pong" });
    return { pong: true, at: new Date().toISOString() };
  },
};
export const schedules = { suite: nightly };
export const events = {
  "deployment.succeeded": (e: EventPayload) =>
    received("events.subscribe", `${e.event} of ${e.appId} at ${e.at}`),
};
export const webhooks = {
  incoming: (r: WebhookRequest) =>
    received("webhooks.incoming", `${r.method}, ${r.body.length} characters`),
};
