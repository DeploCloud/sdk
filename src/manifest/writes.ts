import * as z from "zod";

// The v1 writes Deplo runs today, one group at a time. Each input mirrors Deplo's MCP tool for
// the same operation; a create resolves to its v1 object, a long action to Accepted, any other to null.

const id = z.string().min(1).max(100);
const team = { teamId: id.optional() };
const name = z.string().min(1).max(100);
const color = z.string().max(20);
const text = (max: number) => z.string().max(max);
const app = { appId: id };
const given = (v: object) => Object.values(v).filter((x) => x !== undefined).length;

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
        port: z.number().int().min(1).max(65535).optional(),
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
        port: z.number().int().min(1).max(65535).optional(),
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

/** Every write Deplo runs: organization (group 1), then the app lifecycle (group 2). */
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
}
