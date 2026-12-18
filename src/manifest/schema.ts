import * as z from "zod";
import {
  DEPLO_CAPABILITIES,
  EXTENSION_ACTIONS,
  EXTENSION_ONLY_PERMISSIONS,
  NEVER_GRANTED,
  PARAMETRIZED_PERMISSIONS,
} from "./catalog.js";
import { compareSemver, SEMVER } from "./semver.js";

export const SLUG = /^[a-z0-9][a-z0-9-]{2,47}$/;
const HOST =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const NAME = /^[a-z][a-z0-9_.-]*$/;
// Five fields and no seconds, so nothing runs more than once a minute.
const CRON = /^[0-9A-Za-z*,/-]+( [0-9A-Za-z*,/-]+){4}$/;
const MAX_DESTINATIONS = 5;

const text = z.string().trim().min(1);
const semver = z.string().regex(SEMVER, "must be MAJOR.MINOR.PATCH[-prerelease]");
const inside = (dir: string) =>
  z
    .string()
    .refine(
      (p) => p.startsWith(`${dir}/`) && p.split("/").every((s) => s && s !== "." && s !== ".."),
      `must be a file path inside ${dir}/`,
    );

const userPermission = z.strictObject({
  name: z.string().regex(/^ext\.[a-z0-9-]+\.[a-z0-9_]+$/, "must be ext.<slug>.<function>"),
  label: text,
  reach: z.enum(["resource", "team", "instance"]),
  defaults: z.strictObject({ owner: z.boolean(), member: z.boolean(), viewer: z.boolean() }),
});

export const manifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    slug: z.string().regex(SLUG, "must match ^[a-z0-9][a-z0-9-]{2,47}$"),
    name: text,
    description: text,
    version: semver,
    author: z.strictObject({ name: text, url: z.url({ protocol: /^https?$/ }).optional() }),
    license: text,
    compat: z.strictObject({
      apiVersion: z.literal("v1"),
      deploMin: semver,
      deploMax: semver.nullable(),
    }),
    permissions: z.array(z.string()),
    user_permissions: z.array(userPermission).optional(),
    actions: z.record(z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/), z.string()).optional(),
    settings: z
      .record(
        z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
        z.strictObject({
          type: z.enum(["string", "secret", "url"]),
          label: text,
          required: z.boolean().optional(),
        }),
      )
      .optional(),
    schedules: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
          cron: z.string().regex(CRON, "must be a five-field cron expression"),
        }),
      )
      .optional(),
    ui: z
      .strictObject({
        entry: inside("dist"),
        styles: inside("dist").optional(),
        icon: inside("static").optional(),
        pages: z
          .array(z.strictObject({ path: z.string().startsWith("/"), title: text }))
          .optional(),
      })
      .optional(),
    worker: z
      .strictObject({
        entry: inside("worker"),
        runtime: z.literal("quickjs"),
        timeoutMs: z.number().int().positive().max(10_000).optional(),
        memoryLimitMb: z.number().int().positive().max(64).optional(),
      })
      .optional(),
    storage: z.strictObject({ quotaMb: z.number().int().positive().max(100) }).optional(),
    provides: z
      .never({ error: "provides is not supported in v1: provider contracts come later" })
      .optional(),
  })
  .superRefine((m, ctx) => {
    const issue = (message: string, path: PropertyKey[] = []) =>
      ctx.addIssue({ code: "custom", message, path });

    if (!m.ui && !m.worker) issue("needs ui, worker or both");
    if (m.compat.deploMax && compareSemver(m.compat.deploMin, m.compat.deploMax) > 0)
      issue("deploMax is lower than deploMin", ["compat", "deploMax"]);

    const granted = new Set<string>();
    let destinations = 0;
    m.permissions.forEach((p, i) => {
      const problem = permissionProblem(p, m.settings);
      if (problem) issue(problem, ["permissions", i]);
      if (granted.has(p)) issue(`"${p}" is listed twice`, ["permissions", i]);
      granted.add(p);
      if (p.startsWith("net.fetch")) destinations++;
    });
    if (destinations > MAX_DESTINATIONS)
      issue(`at most ${MAX_DESTINATIONS} outbound destinations`, ["permissions"]);

    if (m.schedules?.length && !granted.has("cron"))
      issue('schedules need the "cron" permission', ["schedules"]);
    const ids = new Set<string>();
    m.schedules?.forEach((s, i) => {
      if (ids.has(s.id)) issue(`schedule "${s.id}" is declared twice`, ["schedules", i, "id"]);
      ids.add(s.id);
    });

    const prefix = `ext.${m.slug}.`;
    const own = new Set<string>();
    m.user_permissions?.forEach((u, i) => {
      if (!u.name.startsWith(prefix))
        issue(`must start with "${prefix}"`, ["user_permissions", i, "name"]);
      if (own.has(u.name)) issue(`"${u.name}" is declared twice`, ["user_permissions", i, "name"]);
      own.add(u.name);
    });
    for (const [fn, perm] of Object.entries(m.actions ?? {})) {
      if (isNeverGranted(perm))
        issue(`"${perm}" is never granted to an extension`, ["actions", fn]);
      else if (!own.has(perm) && !isCapability(perm))
        issue(`"${perm}" is neither a declared user permission nor a Deplo capability`, [
          "actions",
          fn,
        ]);
    }
  });

export type Manifest = z.output<typeof manifestSchema>;

const has = (list: readonly string[], s: string) => list.includes(s);
const isNeverGranted = (s: string) => has(NEVER_GRANTED, s);
const isCapability = (s: string) => has(DEPLO_CAPABILITIES, s);

function permissionProblem(p: string, settings: Manifest["settings"]): string | undefined {
  if (isNeverGranted(p)) return `"${p}" is never granted to an extension`;
  const [name = "", arg] = p.split(": ", 2);
  if (arg === undefined) {
    if (has(EXTENSION_ACTIONS, name) || has(EXTENSION_ONLY_PERMISSIONS, name)) return;
    if (has(PARAMETRIZED_PERMISSIONS, name))
      return `"${name}" needs a parameter: "${name}: <value>"`;
    return `unknown permission "${p}"`;
  }
  if (!has(PARAMETRIZED_PERMISSIONS, name)) return `"${name}" takes no parameter`;
  if (name === "net.fetch")
    return HOST.test(arg) ? undefined : `"${arg}" is not a host name (no scheme, port or path)`;
  if (name === "net.fetch.configurable")
    return settings?.[arg]?.type === "url" ? undefined : `needs a url setting named "${arg}"`;
  return NAME.test(arg) ? undefined : `"${arg}" is not a valid ${name} name`;
}

export type ParseResult = { ok: true; manifest: Manifest } | { ok: false; errors: string[] };

/** Validates a parsed manifest.json; every problem comes back as "path: message". */
export function parseManifest(json: unknown): ParseResult {
  const r = manifestSchema.safeParse(json);
  if (r.success) return { ok: true, manifest: r.data };
  return {
    ok: false,
    errors: r.error.issues.map((i) => `${i.path.join(".") || "manifest"}: ${i.message}`),
  };
}
