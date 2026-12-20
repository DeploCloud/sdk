import * as z from "zod";

// The v1 writes Deplo runs today, one group at a time. Each input mirrors Deplo's MCP tool for
// the same operation; a write that creates something resolves to its v1 object, any other to null.

const id = z.string().min(1).max(100);
const team = { teamId: id.optional() };
const name = z.string().min(1).max(100);
const color = z.string().max(20);

/** Every write of the first group, organization: folders, projects and environments. */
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
  /** delete_folder: its apps move to the top level, or are deleted with deleteApps. */
  "folders.delete": z.strictObject({ ...team, id, deleteApps: z.boolean().optional() }),
  /** create_project: resolves to the Project, with the environments Deplo gives it. */
  "projects.create": z.strictObject({ ...team, name, color: color.optional() }),
  /** update_project: rename or recolour (null clears). */
  "projects.organize": z
    .strictObject({ ...team, id, name: name.optional(), color: color.nullable().optional() })
    .refine((v) => v.name !== undefined || v.color !== undefined, "give a name or a color"),
  /** delete_project: its apps move to the top level, or are deleted with deleteApps. */
  "projects.delete": z.strictObject({ ...team, id, deleteApps: z.boolean().optional() }),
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
}
