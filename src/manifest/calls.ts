import * as z from "zod";
import { SLOT_SHAPES, SLOTS } from "./slots.js";

// The calls that act on no Deplo resource, besides storage. Deplo's Judge checks each one:
// settings.read against `settings`, net.fetch against the declared destinations, the ui ones
// against their permission.

export const FETCH_LIMITS = {
  urlLength: 2048,
  headers: 20,
  /** UTF-8 bytes of the body sent. */
  requestBytes: 256 * 1024,
  /** UTF-8 bytes of the body read back; the rest is dropped and `truncated` is true. */
  responseBytes: 1024 * 1024,
  /** The longest a request waits for its answer. */
  timeoutMs: 8_000,
} as const;

// What the connection itself decides, so a worker cannot point a request elsewhere.
const FIXED_HEADERS = [
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "expect",
  "te",
  "trailer",
  "keep-alive",
];
const headerName = z
  .string()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, "must be a header name")
  .refine(
    (h) => !FIXED_HEADERS.includes(h.toLowerCase()) && !/^proxy-/i.test(h),
    "is set by Deplo",
  );
const headerValue = z
  .string()
  .max(4096)
  .regex(/^[\t\x20-\x7e]*$/, "must be printable ASCII");
const bytes = (s: string) => new TextEncoder().encode(s).length;

const SUBJECTS = ["appId", "deploymentId", "domainId", "databaseId", "serverId"] as const;
const slotSubject = z.string().min(1).max(100).optional();
const tone = z.enum(["neutral", "success", "warning", "error"]);

export const hostInputs = {
  /** One of the settings the manifest declares; null while nobody has set it. */
  "settings.read": z.strictObject({ name: z.string().min(1).max(100) }),
  /**
   * One HTTPS request to a declared host, or to the origin of a url setting declared with
   * net.fetch.configurable. A redirect is not followed: it comes back as the answer.
   */
  "net.fetch": z.strictObject({
    url: z.url({ protocol: /^https$/ }).max(FETCH_LIMITS.urlLength),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z
      .record(headerName, headerValue)
      .refine((h) => Object.keys(h).length <= FETCH_LIMITS.headers, "has too many headers")
      .optional(),
    body: z
      .string()
      .refine((b) => bytes(b) <= FETCH_LIMITS.requestBytes, "is over 256 KB")
      .optional(),
    /** Less than the usual 8 s, for a run with little time left: past it, TIMEOUT. */
    timeoutMs: z.number().int().min(500).max(FETCH_LIMITS.timeoutMs).optional(),
  }),
  /**
   * A toast for the person whose click runs the worker; without one it is BAD_INPUT. A message
   * that is a key of the package's locales is shown in the person's language.
   */
  "ui.toast": z.strictObject({
    message: z.string().trim().min(1).max(200),
    kind: z.enum(["success", "error", "info"]).default("info"),
  }),
  /**
   * What the extension shows in a slot, on the one resource the slot is about, kept until it
   * changes: each call replaces all of it, and a null badge alone removes it. `SLOT_SHAPES` says
   * what each slot takes. A label that is a key of the package's locales is shown in each person's
   * language.
   */
  "ui.slot": z
    .strictObject({
      slot: z.enum(SLOTS),
      appId: slotSubject,
      deploymentId: slotSubject,
      domainId: slotSubject,
      databaseId: slotSubject,
      serverId: slotSubject,
      badge: z
        .strictObject({ label: z.string().trim().min(1).max(40), tone: tone.default("neutral") })
        .nullable(),
      rows: z
        .array(
          z.strictObject({
            label: z.string().trim().min(1).max(40),
            value: z.string().trim().min(1).max(24),
            tone: tone.default("neutral"),
          }),
        )
        .optional(),
      /** Oldest first; `at` in milliseconds since 1970. */
      points: z.array(z.strictObject({ at: z.number().int(), value: z.number() })).optional(),
    })
    .superRefine((v, ctx) => {
      const issue = (message: string, path: PropertyKey[]) =>
        ctx.addIssue({ code: "custom", message, path });
      const { on, label, rows, points } = SLOT_SHAPES[v.slot];
      if (!on) return issue(`"${v.slot}" shows only what the manifest says`, ["slot"]);
      if (!v[on]) issue(`"${v.slot}" needs ${on}`, [on]);
      for (const other of SUBJECTS)
        if (other !== on && v[other]) issue(`"${v.slot}" is about ${on}`, [other]);
      if (v.badge && !label) issue(`"${v.slot}" has no badge`, ["badge"]);
      // A key of the locales is not what is shown: Deplo cuts the text it stands for.
      else if (v.badge && !v.badge.label.startsWith("ui.") && v.badge.label.length > (label ?? 0))
        issue(`"${v.slot}" takes at most ${label} characters`, ["badge", "label"]);
      if ((v.rows?.length ?? 0) > (rows ?? 0))
        issue(`"${v.slot}" takes at most ${rows ?? 0} rows`, ["rows"]);
      if ((v.points?.length ?? 0) > (points ?? 0))
        issue(`"${v.slot}" takes at most ${points ?? 0} points`, ["points"]);
    }),
} as const;

export interface WebhookAnswer {
  status: number;
  /** At most 20, each once whatever its case. */
  headers?: Record<string, string>;
  /** None, not even an empty one, with 204, 205 or 304. */
  body?: string;
}

/** The most a `sync` webhook answers: characters of the whole answer as JSON, escapes included. */
const MAX_ANSWER_CHARS = 1024 * 1024;
const NO_BODY = [204, 205, 304];
// Deplo serves it from the panel's own address: nothing that sets a cookie, redirects, speaks for Deplo
// or is an order to Next or to a proxy in front.
const ANSWER_HEADER =
  /^(?:content-type|cache-control|retry-after|www-authenticate|etag|x-(?!deplo-|middleware-|accel-|sendfile)[a-z0-9!#$%&'*+.^_`|~-]{1,98})$/i;

/** What the handler of a webhook with `sync` must return: anything else is a 502 to the caller. */
export const webhookAnswer: z.ZodType<WebhookAnswer> = z
  .strictObject({
    status: z.number().int().min(200).max(599),
    headers: z
      .record(z.string().regex(ANSWER_HEADER, "is not a header a webhook may answer"), headerValue)
      .refine((h) => Object.keys(h).length <= FETCH_LIMITS.headers, "has too many headers")
      .refine(
        (h) => new Set(Object.keys(h).map((n) => n.toLowerCase())).size === Object.keys(h).length,
        "has the same header twice",
      )
      .optional(),
    body: z.string().optional(),
  })
  .refine((a) => a.body === undefined || !NO_BODY.includes(a.status), {
    error: "must be left out with status 204, 205 and 304",
    path: ["body"],
  })
  .refine((a) => JSON.stringify(a).length <= MAX_ANSWER_CHARS, "is over 1 MB as JSON");

/**
 * What lets a worker reach `url`: a declared `net.fetch` host on the standard port, else the
 * exact origin of a url setting declared with `net.fetch.configurable`, else one of the
 * `approved` origins when `net.fetch.approved` is declared; null is a refusal.
 */
export function fetchDestination(
  permissions: readonly string[],
  url: string,
  settings: Record<string, string | null | undefined>,
  approved: readonly string[] = [],
): { host: string } | { setting: string } | { approved: string } | null {
  const target = URL.canParse(url) ? new URL(url) : null;
  if (target?.protocol !== "https:" || target.username || target.password) return null;
  if (!target.port && permissions.includes(`net.fetch: ${target.hostname}`))
    return { host: target.hostname };
  for (const p of permissions) {
    const [name, setting = ""] = p.split(": ", 2);
    const set = name === "net.fetch.configurable" && settings[setting];
    if (set && URL.canParse(set) && new URL(set).origin === target.origin) return { setting };
  }
  if (permissions.includes("net.fetch.approved") && approved.includes(target.origin))
    return { approved: target.origin };
  return null;
}

export type HostCall = keyof typeof hostInputs;
export type HostCallInput<C extends HostCall> = z.input<(typeof hostInputs)[C]>;

export interface FetchResponse {
  status: number;
  /** Names in lower case; a repeated header is joined with ", ". */
  headers: Record<string, string>;
  /** The body as UTF-8 text. */
  body: string;
  truncated: boolean;
}

/** What each of these calls resolves to. */
export interface HostCallOutputs {
  "settings.read": string | null;
  "net.fetch": FetchResponse;
  "ui.toast": null;
  "ui.slot": null;
}
