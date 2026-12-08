import * as z from "zod";
import { DEPLO_CAPABILITIES, NEVER_GRANTED, parsePermission } from "../v1/catalog.js";

export const SLUG = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
// Five fields and no seconds, so nothing runs more than once a minute.
const CRON = /^\S+( \S+){4}$/;
const MAX_DESTINATIONS = 5;

const semver = z.string().regex(SEMVER, "must be MAJOR.MINOR.PATCH[-prerelease]");
const under = (dir: string) =>
  z
    .string()
    .refine(
      (p) => p.startsWith(`${dir}/`) && !p.split("/").includes(".."),
      `must be a path inside ${dir}/`,
    );

const userPermission = z.strictObject({
  name: z.string().regex(/^ext\.[a-z0-9-]+\.[a-z0-9_]+$/),
  label: z.string().min(1).max(120),
  reach: z.enum(["resource", "team", "instance"]),
  defaults: z.strictObject({
    owner: z.boolean(),
    member: z.boolean(),
    viewer: z.boolean(),
  }),
});

const setting = z.strictObject({
  type: z.enum(["string", "secret", "url"]),
  label: z.string().min(1).max(120),
  required: z.boolean().optional(),
});

export const manifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    slug: z.string().regex(SLUG, "must match ^[a-z0-9][a-z0-9-]{2,47}$"),
    name: z.string().min(1).max(64),
    description: z.string().min(1).max(280),
    version: semver,
    author: z.strictObject({ name: z.string().min(1), url: z.url().optional() }),
    license: z.string().min(1),
    compat: z.strictObject({
      apiVersion: z.literal("v1"),
      deploMin: semver,
      deploMax: semver.nullable(),
    }),
    permissions: z.array(z.string()),
    user_permissions: z.array(userPermission).optional(),
    actions: z.record(z.string().regex(/^[a-z0-9_.-]+$/), z.string()).optional(),
    settings: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/), setting).optional(),
    schedules: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z0-9_-]+$/),
          cron: z.string().regex(CRON, "must be a five-field cron expression"),
        }),
      )
      .optional(),
    ui: z
      .strictObject({
        entry: under("dist"),
        styles: under("dist").optional(),
        icon: under("static").optional(),
        pages: z
          .array(z.strictObject({ path: z.string().startsWith("/"), title: z.string().min(1) }))
          .min(1),
      })
      .optional(),
    worker: z
      .strictObject({
        entry: under("worker"),
        runtime: z.literal("quickjs"),
        timeoutMs: z.number().int().min(100).max(10_000).default(10_000),
        memoryLimitMb: z.number().int().min(8).max(64).default(32),
      })
      .optional(),
    storage: z.strictObject({ quotaMb: z.number().int().min(1).max(100) }).optional(),
  })
  .superRefine((m, ctx) => {
    const issue = (message: string, path: (string | number)[]) =>
      ctx.addIssue({ code: "custom", message, path });

    if (!m.ui && !m.worker) issue("needs ui, worker or both", []);

    const parsed = m.permissions.map(parsePermission);
    parsed.forEach((p, i) => {
      if (!p) issue(`unknown permission "${m.permissions[i]}"`, ["permissions", i]);
    });
    if (new Set(m.permissions).size !== m.permissions.length)
      issue("lists a permission twice", ["permissions"]);
    const has = (name: string) => parsed.some((p) => p?.name === name);

    const destinations = parsed.filter(
      (p) => p?.name === "net.fetch" || p?.name === "net.fetch.configurable",
    ).length;
    if (destinations > MAX_DESTINATIONS)
      issue(`at most ${MAX_DESTINATIONS} outbound destinations`, ["permissions"]);
    for (const p of parsed) {
      if (p?.name !== "net.fetch.configurable") continue;
      if (m.settings?.[p.arg as string]?.type !== "url")
        issue(`net.fetch.configurable needs a url setting "${p.arg}"`, ["permissions"]);
    }

    if (m.schedules?.length && !has("cron"))
      issue('schedules need the "cron" permission', ["schedules"]);
    const ids = m.schedules?.map((s) => s.id) ?? [];
    if (new Set(ids).size !== ids.length) issue("schedule ids must be unique", ["schedules"]);

    const prefix = `ext.${m.slug}.`;
    const own = new Set<string>();
    m.user_permissions?.forEach((u, i) => {
      if (!u.name.startsWith(prefix))
        issue(`must start with "${prefix}"`, ["user_permissions", i, "name"]);
      if (own.has(u.name)) issue("declared twice", ["user_permissions", i, "name"]);
      own.add(u.name);
    });
    const never = new Set<string>(NEVER_GRANTED);
    const capabilities = new Set<string>(DEPLO_CAPABILITIES.filter((c) => !never.has(c)));
    for (const [fn, perm] of Object.entries(m.actions ?? {})) {
      if (never.has(perm)) issue(`"${perm}" is never granted to an extension`, ["actions", fn]);
      else if (!own.has(perm) && !capabilities.has(perm))
        issue(`"${perm}" is neither a declared user permission nor a Deplo capability`, [
          "actions",
          fn,
        ]);
    }
  });

export type Manifest = z.output<typeof manifestSchema>;
export type ManifestInput = z.input<typeof manifestSchema>;

// Throws a readable error listing every problem with its path.
export function parseManifest(json: unknown): Manifest {
  const r = manifestSchema.safeParse(json);
  if (r.success) return r.data;
  throw new Error(
    r.error.issues.map((i) => `${i.path.join(".") || "manifest"}: ${i.message}`).join("\n"),
  );
}

export const schemaName = (slug: string) => `ext_${slug.replaceAll("-", "_")}`;
