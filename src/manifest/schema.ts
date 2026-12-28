import * as z from "zod";
import {
  DEPLO_CAPABILITIES,
  EXTENSION_ACTIONS,
  EXTENSION_ONLY_PERMISSIONS,
  NEVER_GRANTED,
  PARAMETRIZED_PERMISSIONS,
} from "./catalog.js";
import { EVENTS } from "./events.js";
import { INSTANCE_ACTIONS, PROFILES } from "./instance.js";
import { compareSemver, SEMVER } from "./semver.js";
import { MAX_SLOT_ACTION, MAX_SLOT_TITLE, SLOT_SHAPES, SLOTS, type SlotName } from "./slots.js";

export const SLUG = /^[a-z0-9][a-z0-9-]{2,47}$/;
const HOST =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
// Five fields and no seconds, so nothing runs more than once a minute.
const CRON_FIELDS: readonly [min: number, max: number, names?: string][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12, "janfebmaraprmayjunjulaugsepoctnovdec"],
  [0, 7, "sunmontuewedthufrisat"],
];
const MAX_DESTINATIONS = 5;
const MAX_WEBHOOKS = 5;
const MAX_SCHEDULES = 10;
const MAX_QUOTA_MB = 100;
const MAX_PROFILE_QUOTA_MB = 1024;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;

// Read as Deplo's scheduler reads it: one it cannot read would install and never run.
function isCron(expression: string): boolean {
  const fields = expression.split(" ");
  if (fields.length !== CRON_FIELDS.length) return false;
  return CRON_FIELDS.every(([min, max, names = ""], i) =>
    (fields[i] ?? "").split(",").every((part) => {
      const [, from = "", to, step] = /^(\*|\w+)(?:-(\w+))?(?:\/(\d+))?$/.exec(part) ?? [];
      if (step !== undefined && Number(step) === 0) return false;
      if (from === "*") return to === undefined;
      const value = (t: string) => {
        const at = t.length === 3 ? names.indexOf(t.toLowerCase()) : -1;
        return at >= 0 && at % 3 === 0 ? min + at / 3 : /^\d+$/.test(t) ? Number(t) : Number.NaN;
      };
      const [low, high] = [value(from), value(to ?? from)];
      return low >= min && low <= high && high <= max;
    }),
  );
}

/** What a function's input field can name: the kinds reach "resource" covers. */
export const RESOURCE_KINDS = ["app", "database", "project"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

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

const inputField = z.string().regex(IDENTIFIER, "must be a plain identifier");
const actionEntry = z.union([
  z.string(),
  z.strictObject({
    permission: z.string(),
    resource: z
      .strictObject({
        app: inputField.optional(),
        database: inputField.optional(),
        project: inputField.optional(),
      })
      .refine(
        (r) => Object.values(r).filter(Boolean).length === 1,
        "must name exactly one of app, database, project",
      )
      .optional(),
  }),
]);
export type ActionEntry = z.output<typeof actionEntry>;

const pagePath = z.string().startsWith("/");
// A button runs a function on the app, or opens a page of the extension, in a dialog if it says so.
const slot = z.strictObject({
  title: text,
  page: pagePath.optional(),
  actions: z
    .array(
      z.union([
        z.strictObject({ label: text, function: z.string(), sensitive: z.boolean().optional() }),
        z.strictObject({ label: text, page: pagePath, modal: z.boolean().optional() }),
      ]),
    )
    .optional(),
});
export type Slot = z.output<typeof slot>;

export const manifestSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    slug: z.string().regex(SLUG, "must match ^[a-z0-9][a-z0-9-]{2,47}$"),
    name: text,
    description: text,
    version: semver,
    author: z.strictObject({ name: text, url: z.url({ protocol: /^https?$/ }).optional() }),
    license: text,
    /** Only for an extension that ships signed inside a Deplo of that profile. */
    profile: z.enum(PROFILES).optional(),
    compat: z.strictObject({
      apiVersion: z.literal("v1"),
      deploMin: semver,
      deploMax: semver.nullable(),
    }),
    permissions: z.array(z.string()),
    user_permissions: z.array(userPermission).optional(),
    actions: z.record(z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/), actionEntry).optional(),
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
          cron: z.string().refine(isCron, "must be a five-field cron expression"),
        }),
      )
      .max(MAX_SCHEDULES)
      .optional(),
    webhooks: z
      .array(
        z.strictObject({
          id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
          label: text,
          /** The caller waits for what the handler returns, a WebhookAnswer. */
          sync: z.boolean().optional(),
          /** An address with no secret in it: the worker checks who calls. */
          public: z.boolean().optional(),
        }),
      )
      .max(MAX_WEBHOOKS)
      .optional(),
    slots: z.partialRecord(z.enum(SLOTS), slot).optional(),
    ui: z
      .strictObject({
        entry: inside("dist"),
        styles: inside("dist").optional(),
        icon: inside("static").optional(),
        pages: z
          .array(
            z.strictObject({
              path: pagePath,
              title: text,
              /** Outside every team, for the people holding a permission of reach "instance". */
              area: z.literal("instance").optional(),
              /** Its own icon in the menu; without one it takes the extension's. */
              icon: inside("static").optional(),
            }),
          )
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
    storage: z
      .strictObject({ quotaMb: z.number().int().positive().max(MAX_PROFILE_QUOTA_MB) })
      .optional(),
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

    if (!m.profile && m.storage && m.storage.quotaMb > MAX_QUOTA_MB)
      issue(`Too big: at most ${MAX_QUOTA_MB} without a profile`, ["storage", "quotaMb"]);

    const granted = new Set<string>();
    let destinations = 0;
    m.permissions.forEach((p, i) => {
      const problem = permissionProblem(p, m);
      if (problem) issue(problem, ["permissions", i]);
      if (granted.has(p)) issue(`"${p}" is listed twice`, ["permissions", i]);
      granted.add(p);
      if (p.startsWith("net.fetch") && p !== "net.fetch.approved") destinations++;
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

    if (m.webhooks?.length && !m.worker) issue("webhooks need a worker", ["webhooks"]);
    const hooks = new Set<string>();
    m.webhooks?.forEach((w, i) => {
      if (hooks.has(w.id)) issue(`webhook "${w.id}" is declared twice`, ["webhooks", i, "id"]);
      hooks.add(w.id);
      if (w.public && !m.profile)
        issue("a public webhook is only for an extension of the hosting profile", [
          "webhooks",
          i,
          "public",
        ]);
    });

    const pages = new Map(m.ui?.pages?.map((p) => [p.path, p.area]));
    for (const name of SLOTS) {
      const s = m.slots?.[name];
      if (Boolean(s) !== granted.has(`ui.slot: ${name}`))
        issue(`"${name}" needs both its slots entry and the "ui.slot: ${name}" permission`, [
          "slots",
          name,
        ]);
      const opens = (path: string | undefined, at: PropertyKey[]) => {
        if (path !== undefined && !pages.has(path))
          issue(`"${path}" is not one of ui.pages`, ["slots", name, ...at]);
        else if (path !== undefined && pages.get(path))
          issue(`"${path}" is an instance page: a slot opens only pages of the team`, [
            "slots",
            name,
            ...at,
          ]);
      };
      if (s) fits(name, s, (message, at) => issue(message, ["slots", name, ...at]));
      opens(s?.page, ["page"]);
      s?.actions?.forEach((a, i) => {
        if ("page" in a) opens(a.page, ["actions", i, "page"]);
        else if (!Object.hasOwn(m.actions ?? {}, a.function))
          issue(`"${a.function}" is not one of actions`, ["slots", name, "actions", i, "function"]);
      });
    }

    const prefix = `ext.${m.slug}.`;
    const own = new Map<string, string>();
    m.user_permissions?.forEach((u, i) => {
      if (!u.name.startsWith(prefix))
        issue(`must start with "${prefix}"`, ["user_permissions", i, "name"]);
      if (own.has(u.name)) issue(`"${u.name}" is declared twice`, ["user_permissions", i, "name"]);
      own.set(u.name, u.reach);
    });
    for (const [fn, entry] of Object.entries(m.actions ?? {})) {
      const { permission: perm, resource } = readAction(entry);
      const reach = own.get(perm);
      if (isNeverGranted(perm))
        issue(`"${perm}" is never granted to an extension`, ["actions", fn]);
      else if (!reach && !isCapability(perm))
        issue(`"${perm}" is neither a declared user permission nor a Deplo capability`, [
          "actions",
          fn,
        ]);
      else if (resource && !reach)
        issue("a function guarded by a Deplo capability names no resource", ["actions", fn]);
      else if (resource && reach !== "resource")
        issue(`"${perm}" has reach "${reach}": only reach "resource" names a resource`, [
          "actions",
          fn,
        ]);
    }
    const staffed = Object.values(m.actions ?? {}).some(
      (entry) => own.get(readAction(entry).permission) === "instance",
    );
    m.ui?.pages?.forEach((p, i, all) => {
      // Two pages of the team on one path were valid before `area`.
      if (all.slice(0, i).some((q) => q.path === p.path && (p.area || q.area)))
        issue(`page "${p.path}" is declared twice`, ["ui", "pages", i, "path"]);
      if (p.area && !staffed)
        issue('an instance page needs a function whose permission has reach "instance"', [
          "ui",
          "pages",
          i,
          "area",
        ]);
    });
  });

// A longer title or one action more would push Deplo's own content aside.
function fits(name: SlotName, s: Slot, issue: (message: string, at: PropertyKey[]) => void) {
  const { page, actions: most = 0 } = SLOT_SHAPES[name];
  const actions = s.actions ?? [];
  if (page && !s.page) issue("needs the page it opens", ["page"]);
  if (actions.length > most) issue(`takes at most ${most} actions`, ["actions"]);
  if (name === "app.sidebar") return;
  if (!page && most && !s.actions?.length && !SLOT_SHAPES[name].label)
    issue("needs an action", ["actions"]);
  if (s.title.length > MAX_SLOT_TITLE)
    issue(`takes at most ${MAX_SLOT_TITLE} characters`, ["title"]);
  actions.forEach((a, i) => {
    if (a.label.length > MAX_SLOT_ACTION)
      issue(`takes at most ${MAX_SLOT_ACTION} characters`, ["actions", i, "label"]);
  });
}

export type Manifest = z.output<typeof manifestSchema>;

export interface ActionPermission {
  permission: string;
  resource?: { kind: ResourceKind; field: string };
}

/** An `actions` entry in one shape, whether it is the bare permission or the object form. */
export function readAction(entry: ActionEntry): ActionPermission {
  if (typeof entry === "string") return { permission: entry };
  const kind = RESOURCE_KINDS.find((k) => entry.resource?.[k]);
  const field = kind && entry.resource?.[kind];
  return field
    ? { permission: entry.permission, resource: { kind, field } }
    : { permission: entry.permission };
}

const has = (list: readonly string[], s: string) => list.includes(s);
const isNeverGranted = (s: string) => has(NEVER_GRANTED, s);
const isCapability = (s: string) => has(DEPLO_CAPABILITIES, s);

function permissionProblem(
  p: string,
  { settings, profile }: Pick<Manifest, "settings" | "profile">,
): string | undefined {
  if (isNeverGranted(p)) return `"${p}" is never granted to an extension`;
  const [name = "", arg] = p.split(": ", 2);
  if (arg === undefined) {
    if (has(INSTANCE_ACTIONS, name) || name === "net.fetch.approved")
      return profile ? undefined : `"${name}" is only for an extension of the hosting profile`;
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
  if (name === "events.subscribe")
    return has(EVENTS, arg) ? undefined : `"${arg}" is not an event of Deplo`;
  return has(SLOTS, arg) ? undefined : `"${arg}" is not a slot of Deplo`;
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
