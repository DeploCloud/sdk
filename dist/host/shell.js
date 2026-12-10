import { createHmac, timingSafeEqual } from "node:crypto";
import { FRAME_SANDBOX, frameCsp } from "../ui/index.js";
import { DeploError } from "../v1/errors.js";
export { FRAME_SANDBOX, frameCsp };
// The Shell's context token: signed with a key derived from the instance secret, 10 minutes,
// renewed by the Shell and never handed to the frame.
export const CONTEXT_TTL_MS = 10 * 60_000;
export function mintContext(key, c, now = Date.now()) {
    const body = Buffer.from(JSON.stringify({ ...c, exp: now + CONTEXT_TTL_MS })).toString("base64url");
    return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}
export function readContext(key, token, now = Date.now()) {
    const [body = "", sig = ""] = token.split(".");
    const want = createHmac("sha256", key).update(body).digest();
    const got = Buffer.from(sig, "base64url");
    if (got.length !== want.length || !timingSafeEqual(got, want))
        throw new DeploError("FORBIDDEN", "the page's context is not Deplo's");
    const c = JSON.parse(Buffer.from(body, "base64url").toString());
    if (c.exp < now)
        throw new DeploError("FORBIDDEN", "the page's context ran out: reload it");
    return c;
}
// The function permissions this person holds now: cosmetic in the frame, Deplo decides every call.
export async function heldPermissions(host, i, userId, teamId) {
    const perms = [...new Set(Object.values(i.manifest.actions ?? {}))];
    const held = await Promise.all(perms.map((p) => host.core.can(userId, p, teamId)));
    return perms.filter((_, k) => held[k]);
}
// The entries a person sees: a page needs its permission, or any of the extension's functions.
export async function navigation(host, area, userId, teamId) {
    const out = [];
    for (const i of await host.registry.list()) {
        const ui = i.manifest.ui;
        if (!ui || ui.area !== area || i.state !== "active")
            continue;
        if (area === "team" && i.teams !== "all" && teamId && !i.teams.includes(teamId))
            continue;
        const held = await heldPermissions(host, i, userId, area === "team" ? teamId : null);
        const anyFn = !Object.keys(i.manifest.actions ?? {}).length || held.length > 0;
        const pages = [];
        for (const p of ui.pages) {
            const ok = p.permission
                ? held.includes(p.permission) ||
                    (await host.core.can(userId, p.permission, area === "team" ? teamId : null))
                : anyFn;
            if (ok)
                pages.push({ path: p.path, title: p.title, ...(p.icon ? { icon: p.icon } : {}) });
        }
        if (!pages.length)
            continue;
        const home = pages.some((p) => p.path === ui.home)
            ? ui.home
            : pages[0].path;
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
export async function landing(host, userId) {
    const e = (await navigation(host, "instance", userId, null))[0];
    return e ? `/extensions/${e.slug}${e.home === "/" ? "" : e.home}` : null;
}
// What the Shell posts to the frame on load.
export async function initFor(host, slug, path, caller, look) {
    const i = (await host.registry.get(slug)) ??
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
const MIME = {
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
export async function asset(host, slug, path, assetsOrigin) {
    if (!/^(dist|static)\/[A-Za-z0-9._/-]+$/.test(path) || path.includes(".."))
        throw new DeploError("NOT_FOUND", "no such file");
    const body = (await host.registry.files(slug)).get(path) ??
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
const attr = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// The frame's own document: the extension's stylesheet and entry script, served under frameCsp.
export async function frameDocument(host, slug, assetsBase) {
    const ui = (await host.registry.get(slug))?.manifest.ui ??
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
