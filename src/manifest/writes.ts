import * as z from "zod";
import { EVENTS, type EventName } from "./events.js";

// The v1 writes Deplo runs today, one group at a time. Each input mirrors Deplo's MCP tool for
// the same operation; a create resolves to its v1 object, a long action to Accepted, any other to null.

const id = z.string().min(1).max(100);
const team = { teamId: id.optional() };
const name = z.string().min(1).max(100);
const color = z.string().max(20);
const text = (max: number) => z.string().max(max);
const app = { appId: id };
const given = (v: object) => Object.values(v).filter((x) => x !== undefined).length;
const port = z.number().int().min(1).max(65535);
const hostname = z.string().min(1).max(253);

// save_notification_channel. A secret left out of an edit keeps the stored one.
const channel = {
  kind: z.enum(["push", "email", "discord", "webhook", "slack", "telegram", "msteams"]),
  name: name.optional(),
  enabled: z.boolean(),
  url: text(512).optional(),
  target: text(512).optional(),
  emailFrom: text(512).optional(),
  emailProvider: z.enum(["smtp", "resend"]).optional(),
  smtpHost: hostname.optional(),
  smtpPort: port.optional(),
  smtpUser: text(512).optional(),
  events: z.array(z.enum(EVENTS)),
  secret: text(512).optional(),
  secret2: text(512).optional(),
};

// update_app_settings, less what reaches past configure_apps: see apps.configure in the README.
const appSettings = z
  .strictObject({
    ...app,
    name: name.optional(),
    build: z
      .strictObject({
        buildMethod: z.enum(["auto", "railpack", "dockerfile", "compose"]).optional(),
        buildCommand: text(1000).optional(),
        installCommand: text(1000).optional(),
        startCommand: text(1000).optional(),
        rootDir: text(500).optional(),
        outputDir: text(500).optional(),
        runtimeVersion: text(50).optional(),
        port: port.optional(),
        buildCache: z.boolean().optional(),
      })
      .optional(),
    resources: z
      .strictObject({
        memoryMb: z.number().int().optional(),
        cpuMilli: z.number().int().optional(),
        pidsLimit: z.number().int().optional(),
        storageGb: z.number().int().optional(),
      })
      .optional(),
    autoDeploy: z.boolean().optional(),
    framework: text(100).nullable().optional(),
    healthCheck: z
      .strictObject({
        type: z.enum(["http", "command"]),
        path: text(500).optional(),
        port: port.optional(),
        command: text(1000).optional(),
        intervalS: z.number().int().default(30),
        timeoutS: z.number().int().default(10),
        retries: z.number().int().default(3),
        startPeriodS: z.number().int().default(30),
      })
      .nullable()
      .optional(),
    restartWhenUnresponsive: z.boolean().optional(),
    replicas: z.number().int().min(1).max(10).optional(),
    stickySessions: z.boolean().optional(),
    rollbackKeep: z.number().int().min(0).optional(),
    buildServerId: id.nullable().optional(),
    buildFallback: z.boolean().optional(),
  })
  .refine((v) => given(v) > 1, "give at least one setting");

// add_domain and update_domain, less what the MCP tools do not offer (tunnel, proxy, www, middlewares).
const routing = {
  service: text(100).optional(),
  port: port.optional(),
  certProvider: z.enum(["none", "letsencrypt", "custom"]).optional(),
  securityHeaders: z.boolean().optional(),
  corsOrigins: z.array(text(500)).max(50).optional(),
};

const note = text(1000);
const vulnIds = z.array(text(200).min(1)).min(1).max(200);
const rest = <T extends object>(v: T, ...skip: string[]) =>
  given(Object.fromEntries(Object.entries(v).filter(([k]) => !skip.includes(k)))) > 0;

// create_cron_job and update_cron_job share these, as the dashboard's dialog does.
const cronOptions = {
  enabled: z.boolean().optional(),
  timeoutSeconds: z.number().int().min(1).optional(),
  maxAttempts: z.number().int().min(1).optional(),
  keepRuns: z.number().int().min(10).max(500).optional(),
  overlap: z.enum(["skip", "allow"]).optional(),
  shell: z.enum(["sh", "bash"]).optional(),
  user: text(100).optional(),
  workdir: text(500).optional(),
  env: z
    .array(z.strictObject({ key: text(255).min(1), value: text(65536).optional() }))
    .max(100)
    .optional(),
};

const database = { databaseId: id };
const command = text(10_000).min(1);
const schedule = text(100).min(1);
const retentionCount = z.number().int().min(1).optional();

/** Every write Deplo runs: organization (group 1), the app lifecycle (group 2), the rest of the app (group 3), databases and backups (group 4). */
export const writeInputs = {
  /** create_folder: resolves to the Folder. */
  "folders.create": z.strictObject({
    ...team,
    name,
    parentId: id.optional(),
    color: color.optional(),
  }),
  /** update_folder: rename, recolour (null clears) or move (null is the top level). */
  "folders.organize": z
    .strictObject({
      ...team,
      id,
      name: name.optional(),
      color: color.nullable().optional(),
      parentId: id.nullable().optional(),
    })
    .refine(
      (v) => v.name !== undefined || v.color !== undefined || v.parentId !== undefined,
      "give a name, a color or a parentId",
    ),
  /** delete_folder, without its apps: an app is deleted with apps.delete. */
  "folders.delete": z.strictObject({ ...team, id }),
  /** create_project: resolves to the Project, with the environments Deplo gives it. */
  "projects.create": z.strictObject({ ...team, name, color: color.optional() }),
  /** update_project: rename or recolour (null clears). */
  "projects.organize": z
    .strictObject({ ...team, id, name: name.optional(), color: color.nullable().optional() })
    .refine((v) => v.name !== undefined || v.color !== undefined, "give a name or a color"),
  /** delete_project, without its apps: an app is deleted with apps.delete. */
  "projects.delete": z.strictObject({ ...team, id }),
  /** create_environment, update_environment and delete_environment, chosen by `op`. */
  "environments.manage": z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("create"), ...team, projectId: id, name }),
    z
      .strictObject({
        op: z.literal("update"),
        ...team,
        id,
        name: name.optional(),
        makeDefault: z.boolean().optional(),
        branch: z.string().max(200).optional(),
      })
      .refine(
        (v) => v.name !== undefined || v.makeDefault === true || v.branch !== undefined,
        "give a name, makeDefault or a branch",
      ),
    z.strictObject({ op: z.literal("delete"), ...team, id }),
  ]),
  /** create_app, from a repository or an image: resolves to the App, which is not deployed. */
  "apps.create": z.strictObject({
    ...team,
    name,
    source: z.enum(["GIT", "GITHUB", "DOCKER_IMAGE"]),
    repoUrl: text(500).optional(),
    repo: text(200).optional(),
    branch: text(200).optional(),
    installationId: id.optional(),
    connectionId: id.optional(),
    dockerImage: text(500).optional(),
    serverId: id.optional(),
    projectId: id.optional(),
    environmentId: id.optional(),
    folderId: id.optional(),
    autoDeploy: z.boolean().optional(),
  }),
  /** update_app_settings: only the fields given change. */
  "apps.configure": appSettings,
  /** move_app: into one folder, project or environment, or with none to the top level. */
  "apps.move": z
    .strictObject({
      ...app,
      folderId: id.optional(),
      projectId: id.optional(),
      environmentId: id.optional(),
    })
    .refine((v) => given(v) <= 2, "give one of folderId, projectId or environmentId"),
  /** delete_app: the app, its containers and its volumes. */
  "apps.delete": z.strictObject(app),
  /** deploy_app: the latest commit or image. Resolves once it is queued. */
  "apps.deploy": z.strictObject(app),
  /** rebuild_app: rebuilt from scratch, replacing the running stack. Resolves once it is queued. */
  "apps.redeploy": z.strictObject(app),
  /** cancel_deployments: one deployment by its id, or every one in flight of an app. */
  "apps.deploy.cancel": z
    .strictObject({ ...team, id: id.optional(), appId: id.optional() })
    .refine((v) => !v.id !== !v.appId, "give id or appId"),
  /** rollback_deployment: back to a deployment that can be rolled back to. Resolves once queued. */
  "apps.rollback": z.strictObject({ ...team, deploymentId: id }),
  /** control_app with start. Resolves as soon as it starts: follow it with apps.read. */
  "apps.start": z.strictObject(app),
  /** stop_app. Resolves as soon as it starts: follow it with apps.read. */
  "apps.stop": z.strictObject(app),
  /** A stop, then a start. Resolves as soon as it starts: follow it with apps.read. */
  "apps.restart": z.strictObject(app),
  /** add_domain, update_domain, verify_domain and set_primary_domain, chosen by `op`. */
  "domains.write": z.discriminatedUnion("op", [
    z.strictObject({
      op: z.literal("add"),
      ...app,
      name: hostname,
      ...routing,
      pathPrefix: text(500).optional(),
      stripPrefix: z.boolean().optional(),
    }),
    z
      .strictObject({ op: z.literal("update"), ...team, id, name: hostname.optional(), ...routing })
      .refine((v) => rest(v, "op", "teamId", "id"), "give at least one field"),
    z.strictObject({ op: z.literal("verify"), ...team, id }),
    z.strictObject({ op: z.literal("primary"), ...team, id }),
  ]),
  /** remove_domain: the hostname stops routing to its app. */
  "domains.delete": z.strictObject({ ...team, id }),
  /** set_env_var (a secret unless secret is false), set_env_note and import_env, chosen by `op`. */
  "apps.env.write": z.discriminatedUnion("op", [
    z.strictObject({
      op: z.literal("set"),
      ...app,
      key: text(255).min(1),
      value: text(65536),
      secret: z.boolean().optional(),
      note: note.optional(),
    }),
    z.strictObject({ op: z.literal("note"), ...team, id, note: note.optional() }),
    z.strictObject({ op: z.literal("import"), ...app, blob: text(1_000_000) }),
  ]),
  /** delete_env_var, by the id apps.env.read gives. */
  "apps.env.delete": z.strictObject({ ...team, id }),
  /** set_basic_auth_user (add, or a new password by id) and remove_basic_auth_user. */
  "apps.basic_auth.write": z.discriminatedUnion("op", [
    z.strictObject({
      op: z.literal("add"),
      ...app,
      username: text(100).min(1),
      password: text(1000).min(1),
    }),
    z.strictObject({ op: z.literal("update"), ...team, id, password: text(1000).min(1) }),
    z.strictObject({ op: z.literal("remove"), ...team, id }),
  ]),
  /** The cron tools of an app: create, update, delete, run now, cancel a run, the app's switch. */
  "apps.crons.manage": z.discriminatedUnion("op", [
    z.strictObject({
      op: z.literal("create"),
      ...app,
      name,
      command: text(10_000).min(1),
      schedule: text(100).min(1),
      timezone: text(100).optional(),
      description: text(1000).optional(),
      service: text(100).optional(),
      ...cronOptions,
    }),
    z
      .strictObject({
        op: z.literal("update"),
        ...team,
        id,
        name: name.optional(),
        command: text(10_000).min(1).optional(),
        schedule: text(100).min(1).optional(),
        timezone: text(100).optional(),
        description: text(1000).optional(),
        service: text(100).optional(),
        ...cronOptions,
      })
      .refine((v) => rest(v, "op", "teamId", "id"), "give at least one field"),
    z.strictObject({ op: z.literal("delete"), ...team, id }),
    z.strictObject({ op: z.literal("run"), ...team, id }),
    z.strictObject({ op: z.literal("cancel"), ...team, id }),
    z.strictObject({ op: z.literal("switch"), ...app, enabled: z.boolean() }),
  ]),
  /** set_app_preview_settings, deploy_pull_request, redeploy, approve and destroy a preview. */
  "apps.previews.manage": z.discriminatedUnion("op", [
    z
      .strictObject({
        op: z.literal("settings"),
        ...app,
        enabled: z.boolean().optional(),
        autoDeploy: z.boolean().optional(),
        buildDrafts: z.boolean().optional(),
        comment: z.boolean().optional(),
        baseDomain: hostname.optional(),
        https: z.boolean().optional(),
        forkPolicy: z.enum(["deny", "approve", "allow"]).optional(),
        requiredLabels: z.array(text(100)).max(20).optional(),
        maxActive: z.number().int().min(1).max(50).optional(),
        ttlDays: z.number().int().min(1).max(365).optional(),
        port: port.optional(),
        serverId: id.optional(),
      })
      .refine((v) => rest(v, "op", "appId"), "give at least one setting"),
    z.strictObject({ op: z.literal("deploy"), ...app, prNumber: z.number().int().min(1) }),
    z.strictObject({ op: z.literal("redeploy"), ...team, id }),
    z.strictObject({ op: z.literal("approve"), ...team, id }),
    z.strictObject({ op: z.literal("destroy"), ...team, id }),
  ]),
  /** ignore_security_update and unignore_security_update, on an app. */
  "apps.security.ignore": z.discriminatedUnion("op", [
    z.strictObject({
      op: z.literal("ignore"),
      ...app,
      vulnIds,
      reason: text(500).optional(),
      days: z.union([z.literal(30), z.literal(90), z.literal(180)]).optional(),
    }),
    z.strictObject({ op: z.literal("unignore"), ...app, vulnIds }),
  ]),
  /** One command in the app's container, only when a person turned its console on. */
  "apps.console": z.strictObject({ ...app, command, target: text(200).min(1).optional() }),
  /** create_database: resolves to the Database, still provisioning. */
  "databases.create": z.strictObject({
    ...team,
    name,
    type: z.enum(["postgres", "mysql", "mariadb", "mongodb", "redis"]),
    version: text(50).min(1),
    serverId: id.optional(),
    dbName: text(100).optional(),
    username: text(100).optional(),
  }),
  /** update_database, less the public port and the server move: see databases.configure in the README. */
  "databases.configure": z
    .strictObject({
      ...database,
      name: name.optional(),
      version: text(50).min(1).optional(),
      customImage: text(500).optional(),
      customCommand: text(1000).optional(),
      resources: z
        .strictObject({
          memoryMb: z.number().int().optional(),
          cpuMilli: z.number().int().optional(),
          storageGb: z.number().int().optional(),
          pidsLimit: z.number().int().optional(),
        })
        .optional(),
      environmentId: id.nullable().optional(),
    })
    .refine((v) => given(v) > 1, "give at least one setting"),
  /** control_database with start. Resolves as soon as it starts: follow it with databases.read. */
  "databases.start": z.strictObject(database),
  /** control_database with stop. Resolves as soon as it starts: follow it with databases.read. */
  "databases.stop": z.strictObject(database),
  /** control_database with restart. Resolves as soon as it starts: follow it with databases.read. */
  "databases.restart": z.strictObject(database),
  /** delete_database: the database, its container, its volume and its backups. */
  "databases.delete": z.strictObject(database),
  /** One command in the database's container. */
  "databases.console": z.strictObject({ ...database, command }),
  /** set_backup_schedule and delete_backup_schedule, chosen by `op`; an edit gives the whole schedule. */
  "backups.schedule.write": z.discriminatedUnion("op", [
    z
      .strictObject({
        op: z.literal("create"),
        ...team,
        name,
        appId: id.optional(),
        databaseId: id.optional(),
        destinationId: id,
        schedule,
        retentionCount,
        timezone: text(100).optional(),
      })
      .refine((v) => !v.appId !== !v.databaseId, "give appId or databaseId"),
    z.strictObject({
      op: z.literal("update"),
      ...team,
      id,
      name,
      destinationId: id,
      schedule,
      retentionCount,
      timezone: text(100).optional(),
    }),
    z.strictObject({ op: z.literal("switch"), ...team, id, enabled: z.boolean() }),
    z.strictObject({ op: z.literal("delete"), ...team, id }),
  ]),
  /** run_backup: an app or a database to a destination, or a schedule ahead of its time. */
  "backups.run": z
    .strictObject({
      ...team,
      appId: id.optional(),
      databaseId: id.optional(),
      scheduleId: id.optional(),
      destinationId: id.optional(),
    })
    .refine(
      (v) => given({ a: v.appId, d: v.databaseId, s: v.scheduleId }) === 1,
      "give one of appId, databaseId, scheduleId",
    )
    .refine(
      (v) => !v.scheduleId === !!v.destinationId,
      "an app or a database needs destinationId, a schedule has its own",
    ),
  /** restore_backup, for a database's backup: it overwrites the live data. An app's is UNAVAILABLE. */
  "backups.restore": z.strictObject({ ...team, runId: id }),
  /** delete_backup_run: one backup and the artifact it stored. */
  "backups.delete": z.strictObject({ ...team, runId: id }),
  /** The notification channel tools, chosen by `op`; an edit gives the whole channel. */
  "notifications.manage": z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("list"), ...team }),
    z.strictObject({ op: z.literal("create"), ...team, ...channel }),
    z.strictObject({ op: z.literal("update"), ...team, id, ...channel }),
    z.strictObject({ op: z.literal("test"), ...team, id }),
    z.strictObject({ op: z.literal("delete"), ...team, id }),
  ]),
  /** The registry tools, chosen by `op`: Deplo tries the login before it stores it. */
  "registries.manage": z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("list"), ...team }),
    z.strictObject({
      op: z.literal("add"),
      ...team,
      name,
      type: z.enum(["dockerhub", "ghcr", "gitlab", "generic"]),
      username: text(200).min(1),
      password: text(10_000).min(1),
      registryUrl: text(500).optional(),
    }),
    z.strictObject({ op: z.literal("delete"), ...team, id }),
  ]),
  /** The panel's "save metrics" switch: one for every team, and off drops the history kept so far. */
  "monitoring.manage": z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("read"), ...team }),
    z.strictObject({ op: z.literal("switch"), ...team, enabled: z.boolean() }),
  ]),
} as const;

export type WriteAction = keyof typeof writeInputs;
export type WriteInput<A extends WriteAction> = z.input<(typeof writeInputs)[A]>;

export interface Folder {
  id: string;
  teamId: string;
  name: string;
  parentId: string | null;
  color: string | null;
  createdAt: string;
}

export interface Environment {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  kind: "production" | "preview" | "development" | "custom";
  gitBranch: string;
  isDefault: boolean;
}

/** The app of apps.list, apps.read and apps.create (extension-sdk.md §4). */
export interface App {
  id: string;
  teamId: string;
  slug: string;
  name: string;
  status: "running" | "stopped" | "deploying" | "busy" | "error";
  url: string | null;
  projectId: string | null;
  environmentId: string | null;
  folderId: string | null;
  updatedAt: string;
}

/** What a long action resolves to as soon as it starts. */
export interface Accepted {
  accepted: true;
}

/** A cron or backup run started now. */
export interface AcceptedRun extends Accepted {
  runId: string;
}

/** A preview being built. */
export interface AcceptedPreview extends Accepted {
  previewId: string;
}

/** A long action that queued a deployment: follow it by its id. */
export interface AcceptedDeployment extends Accepted {
  deploymentId: string;
}

export interface Project {
  id: string;
  teamId: string;
  name: string;
  slug: string;
  color: string | null;
  environments: Environment[];
  createdAt: string;
}

/** The domain of domains.read and domains.write's add. */
export interface Domain {
  id: string;
  teamId: string;
  appId: string;
  name: string;
  status: "ready" | "pending" | "misconfigured" | "error";
  primary: boolean;
  https: boolean;
  redirectTo: string | null;
  pathPrefix: string | null;
  createdAt: string;
}

/** The variable of apps.env.read and apps.env.write's set: a secret's value is always null. */
export interface EnvVar {
  id: string;
  key: string;
  value: string | null;
  secret: boolean;
}

/** A basic-auth login: the password is never returned. */
export interface BasicAuthUser {
  id: string;
  appId: string;
  username: string;
  createdAt: string;
  updatedAt: string;
}

/** An app's cron job, the fields of Deplo's list_cron_jobs. */
export interface CronJob {
  id: string;
  appId: string;
  name: string;
  description: string;
  command: string;
  schedule: string;
  timezone: string;
  enabled: boolean;
  service: string | null;
  overlap: "skip" | "allow";
  timeoutSeconds: number;
  maxAttempts: number;
  envKeys: string[];
  lastRunAt: string | null;
  lastStatus: string | null;
  nextRunAt: string | null;
}

/** The database of databases.list, databases.read and databases.create: never its connection string. */
export interface Database {
  id: string;
  teamId: string;
  name: string;
  engine: string;
  version: string;
  status: "running" | "stopped" | "deploying" | "busy" | "error";
  environmentId: string | null;
  createdAt: string;
}

/** The backup schedule of backups.read and backups.schedule.write's create. */
export interface Backup {
  id: string;
  teamId: string;
  name: string;
  target: { kind: "app" | "database"; id: string | null };
  schedule: string;
  timezone: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: "success" | "failed" | "running" | "cancelled" | "never";
  createdAt: string;
}

/** A notification channel: its secrets are never returned, and an address that is one comes masked. */
export interface NotificationChannel {
  id: string;
  kind: "push" | "email" | "discord" | "webhook" | "slack" | "telegram" | "msteams";
  name: string;
  enabled: boolean;
  url: string;
  target: string;
  events: EventName[];
}

/** A registry login: the password is never returned. */
export interface Registry {
  id: string;
  name: string;
  type: "dockerhub" | "ghcr" | "gitlab" | "generic";
  registryUrl: string;
  username: string;
  createdAt: string;
}

/** Whether Deplo keeps the metrics history of servers, apps and databases. */
export interface MonitoringSettings {
  saveMetrics: boolean;
}

/** What a console command printed, as the panel's console shows it. */
export interface ConsoleOutput {
  output: string;
}

/** What each write resolves to. */
export interface WriteOutputs {
  "folders.create": Folder;
  "folders.organize": null;
  "folders.delete": null;
  "projects.create": Project;
  "projects.organize": null;
  "projects.delete": null;
  "environments.manage": Environment | null;
  "apps.create": App;
  "apps.configure": null;
  "apps.move": null;
  "apps.delete": null;
  "apps.deploy": AcceptedDeployment;
  "apps.redeploy": AcceptedDeployment;
  "apps.deploy.cancel": null;
  "apps.rollback": AcceptedDeployment;
  "apps.start": Accepted;
  "apps.stop": Accepted;
  "apps.restart": Accepted;
  "domains.write": Domain | null;
  "domains.delete": null;
  "apps.env.write": EnvVar | { added: number; skippedSecrets: number } | null;
  "apps.env.delete": null;
  "apps.basic_auth.write": BasicAuthUser | null;
  "apps.crons.manage": CronJob | AcceptedRun | null;
  "apps.previews.manage": AcceptedPreview | null;
  "apps.security.ignore": null;
  "apps.console": ConsoleOutput;
  "databases.create": Database;
  "databases.configure": null;
  "databases.start": Accepted;
  "databases.stop": Accepted;
  "databases.restart": Accepted;
  "databases.delete": null;
  "databases.console": ConsoleOutput;
  "backups.schedule.write": Backup | null;
  "backups.run": AcceptedRun;
  "backups.restore": Accepted;
  "backups.delete": null;
  "notifications.manage": NotificationChannel | NotificationChannel[] | null;
  "registries.manage": Registry[] | null;
  "monitoring.manage": MonitoringSettings;
}
