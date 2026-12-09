import * as z from "zod";
import {
  DEPLO_CAPABILITIES,
  DEPLO_INSTANCE_PERMISSIONS,
  INSTANCE_ACTIONS,
  NEVER_GRANTED,
  PROFILES,
  parsePermission,
} from "../v1/catalog.js";
import { isEvent } from "../v1/events.js";
import { isSlot } from "../v1/slots.js";

export const SLUG = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
// Five fields and no seconds, so nothing runs more than once a minute.
const CRON = /^\S+( \S+){4}$/;
const MAX_DESTINATIONS = 5;

const ROUTE_PATH = /^(\/([A-Za-z0-9._~-]+|\{[a-z][A-Za-z0-9]*\}))+$/;
const PAGE_PATH = /^\/([a-z0-9-]+(\/[a-z0-9-]+)*)?$/;
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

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
    profile: z.enum(PROFILES).optional(),
    // Inbound HTTP under /api/ext/<slug>; a bearer is checked by Deplo against a hash column.
    routes: z
      .array(
        z.strictObject({
          method: z.enum(HTTP_METHODS),
          path: z.string().regex(ROUTE_PATH, "must be a path like /v1/items/{itemId}"),
          auth: z
            .strictObject({
              bearer: z
                .string()
                .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/, "must be table.column"),
            })
            .optional(),
        }),
      )
      .optional(),
    ui: z
      .strictObject({
        entry: under("dist"),
        styles: under("dist").optional(),
        icon: under("static").optional(),
        // team: the team sidebar; instance: the staff navigation, outside any team.
        area: z.enum(["team", "instance"]).default("team"),
        home: z.string().regex(PAGE_PATH).optional(),
        pages: z
          .array(
            z.strictObject({
              path: z.string().regex(PAGE_PATH, "must be a fixed path like /items"),
              title: z.string().min(1).max(64),
              icon: z
                .string()
                .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be an icon name")
                .optional(),
              permission: z.string().optional(),
            }),
          )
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

    const destinations = parsed.filter((p) => p?.name.startsWith("net.fetch")).length;
    if (destinations > MAX_DESTINATIONS)
      issue(`at most ${MAX_DESTINATIONS} outbound destinations`, ["permissions"]);
    for (const p of parsed) {
      if (p?.name !== "net.fetch.configurable") continue;
      if (m.settings?.[p.arg as string]?.type !== "url")
        issue(`net.fetch.configurable needs a url setting "${p.arg}"`, ["permissions"]);
    }

    parsed.forEach((p, i) => {
      if (p?.name === "events.subscribe" && !isEvent(p.arg as string))
        issue(`no Deplo event "${p.arg}"`, ["permissions", i]);
      if (p?.name === "ui.slot" && !isSlot(p.arg as string))
        issue(`no slot "${p.arg}"`, ["permissions", i]);
    });
    if (parsed.some((p) => p?.name === "events.subscribe" || p?.name === "ui.slot") && !m.worker)
      issue("events and slots are answered by a worker", ["worker"]);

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
    const instance = new Set<string>(DEPLO_INSTANCE_PERMISSIONS);
    const guard = (perm: string, path: (string | number)[]) => {
      if (never.has(perm)) issue(`"${perm}" is never granted to an extension`, path);
      else if (!own.has(perm) && !capabilities.has(perm) && !instance.has(perm))
        issue(`"${perm}" is not a declared user permission nor a Deplo permission`, path);
    };
    for (const [fn, perm] of Object.entries(m.actions ?? {})) guard(perm, ["actions", fn]);

    const instanceActions = new Set<string>(INSTANCE_ACTIONS);
    if (!m.profile && m.permissions.some((p) => instanceActions.has(p)))
      issue("instance actions need a profile: only a preinstalled extension holds them", [
        "permissions",
      ]);

    const keys = (m.routes ?? []).map((r) => `${r.method} ${r.path}`);
    if (new Set(keys).size !== keys.length) issue("a route is declared twice", ["routes"]);
    if (m.routes?.length && !has("http.inbound"))
      issue('routes need the "http.inbound" permission', ["routes"]);
    m.routes?.forEach((r, i) => {
      const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((x) => x[1]);
      if (new Set(params).size !== params.length)
        issue("a path parameter is named twice", ["routes", i, "path"]);
    });

    if (m.ui) {
      const paths = m.ui.pages.map((p) => p.path);
      if (new Set(paths).size !== paths.length) issue("a page is declared twice", ["ui", "pages"]);
      if (m.ui.home && m.ui.area !== "instance")
        issue("only the instance area has a home", ["ui", "home"]);
      if (m.ui.home && !paths.includes(m.ui.home)) issue("home must be a page", ["ui", "home"]);
      const reach = new Map(m.user_permissions?.map((u) => [u.name, u.reach]));
      m.ui.pages.forEach((p, i) => {
        if (!p.permission) return;
        guard(p.permission, ["ui", "pages", i, "permission"]);
        // Staff pages live outside any team, so a team permission could never open them.
        const outside = reach.get(p.permission) === "instance" || instance.has(p.permission);
        if (m.ui?.area === "instance" && !outside)
          issue("an instance page needs an instance permission", ["ui", "pages", i, "permission"]);
      });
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
