import { createHmac, timingSafeEqual } from "node:crypto";
import { type Brand, FRAME_SANDBOX, frameCsp, type Init, type Theme } from "../ui/index.js";
import { DeploError } from "../v1/errors.js";
import type { Caller, Host } from "./host.js";
import type { Installation } from "./types.js";

export { FRAME_SANDBOX, frameCsp };

// The Shell's context token: signed with a key derived from the instance secret, 10 minutes,
// renewed by the Shell and never handed to the frame.
export const CONTEXT_TTL_MS = 10 * 60_000;

export interface ContextClaims {
  slug: string;
  userId: string;
  teamId: string | null;
  exp: number;
}

export function mintContext(key: string, c: Omit<ContextClaims, "exp">, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...c, exp: now + CONTEXT_TTL_MS })).toString(
    "base64url",
  );
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

export function readContext(key: string, token: string, now = Date.now()): ContextClaims {
  const [body = "", sig = ""] = token.split(".");
  const want = createHmac("sha256", key).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want))
    throw new DeploError("FORBIDDEN", "the page's context is not Deplo's");
  const c = JSON.parse(Buffer.from(body, "base64url").toString()) as ContextClaims;
  if (c.exp < now) throw new DeploError("FORBIDDEN", "the page's context ran out: reload it");
  return c;
}

export interface NavPage {
  path: string;
  title: string;
  icon?: string;
}
export interface NavEntry {
  slug: string;
  name: string;
  area: "team" | "instance";
  icon: string | null;
  home: string;
  pages: NavPage[];
}

// The function permissions this person holds now: cosmetic in the frame, Deplo decides every call.
export async function heldPermissions(
  host: Host,
  i: Installation,
  userId: string,
  teamId: string | null,
): Promise<string[]> {
  const perms = [...new Set(Object.values(i.manifest.actions ?? {}))];
  const held = await Promise.all(perms.map((p) => host.core.can(userId, p, teamId)));
  return perms.filter((_, k) => held[k]);
}

// The entries a person sees: a page needs its permission, or any of the extension's functions.
export async function navigation(
  host: Host,
  area: "team" | "instance",
  userId: string,
  teamId: string | null,
): Promise<NavEntry[]> {
  const out: NavEntry[] = [];
  for (const i of await host.registry.list()) {
    const ui = i.manifest.ui;
    if (!ui || ui.area !== area || i.state !== "active") continue;
    if (area === "team" && i.teams !== "all" && teamId && !i.teams.includes(teamId)) continue;
    const held = await heldPermissions(host, i, userId, area === "team" ? teamId : null);
    const anyFn = !Object.keys(i.manifest.actions ?? {}).length || held.length > 0;
    const pages: NavPage[] = [];
    for (const p of ui.pages) {
      const ok = p.permission
        ? held.includes(p.permission) ||
          (await host.core.can(userId, p.permission, area === "team" ? teamId : null))
        : anyFn;
      if (ok) pages.push({ path: p.path, title: p.title, ...(p.icon ? { icon: p.icon } : {}) });
    }
    if (!pages.length) continue;
    const home = pages.some((p) => p.path === ui.home)
      ? (ui.home as string)
      : (pages[0] as NavPage).path;
    out.push({
      slug: i.slug,
      name: i.manifest.name,
      area,
      icon: ui.icon ? `static/${ui.icon.slice(7)}` : null,
      home,
      pages,
    });
  }
  return out;
}

// Staff land on the first instance extension's home they can open, or on Deplo's own start.
export async function landing(host: Host, userId: string): Promise<string | null> {
  const e = (await navigation(host, "instance", userId, null))[0];
  return e ? `/extensions/${e.slug}${e.home === "/" ? "" : e.home}` : null;
}

// What the Shell posts to the frame on load.
export async function initFor(
  host: Host,
  slug: string,
  path: string,
  caller: Caller & { locale: string },
  look: { theme: Theme; brand: Brand },
): Promise<Init> {
  const i =
    (await host.registry.get(slug)) ??
    (() => {
      throw new DeploError("NOT_FOUND", `no extension ${slug}`);
    })();
  const area = i.manifest.ui?.area ?? "team";
  const teamId = area === "team" ? caller.teamId : null;
  return {
    type: "deplo:init",
    v: 2,
    path,
    theme: look.theme,
    locale: caller.locale,
    messages: await host.messages(slug, caller.locale),
    brand: look.brand,
    user: caller.user,
    permissions: await heldPermissions(host, i, caller.user.id, teamId),
    area,
    teamId,
  };
}

const MIME: Record<string, string> = {
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  html: "text/html",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  woff2: "font/woff2",
  json: "application/json",
};

// dist/ and static/ only, each answer under the frame's sandbox CSP, even when opened in a tab.
export async function asset(host: Host, slug: string, path: string, assetsOrigin: string) {
  if (!/^(dist|static)\/[A-Za-z0-9._/-]+$/.test(path) || path.includes(".."))
    throw new DeploError("NOT_FOUND", "no such file");
  const body =
    (await host.registry.files(slug)).get(path) ??
    (() => {
      throw new DeploError("NOT_FOUND", "no such file");
    })();
  return {
    body,
    headers: {
      "content-type": MIME[path.split(".").pop() ?? ""] ?? "application/octet-stream",
      "content-security-policy": frameCsp(assetsOrigin),
      "x-content-type-options": "nosniff",
      "cache-control": "no-cache",
      // The sandboxed frame has an opaque origin: module scripts and fonts load only with CORS.
      "access-control-allow-origin": "*",
    },
  };
}

const attr = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The frame's own document: the extension's stylesheet and entry script, served under frameCsp.
export async function frameDocument(host: Host, slug: string, assetsBase: string) {
  const ui =
    (await host.registry.get(slug))?.manifest.ui ??
    (() => {
      throw new DeploError("NOT_FOUND", `${slug} has no pages`);
    })();
  const base = assetsBase.endsWith("/") ? assetsBase : `${assetsBase}/`;
  const css = ui.styles ? `<link rel="stylesheet" href="${attr(base + ui.styles)}">` : "";
  return {
    body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${css}</head><body><script type="module" src="${attr(base + ui.entry)}"></script></body></html>`,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": frameCsp(new URL(base).origin),
      "x-content-type-options": "nosniff",
      "cache-control": "no-cache",
    },
  };
}
