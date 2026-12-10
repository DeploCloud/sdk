import { DeploError } from "../v1/errors.js";
import { translator } from "../v1/i18n.js";
export { DeploError, ERROR_CODES } from "../v1/errors.js";
export { format, translator } from "../v1/i18n.js";
// The frame the Shell puts a page in. allow-forms lets a form fire submit; form-action 'none' sends nothing.
export const FRAME_SANDBOX = "allow-scripts allow-forms";
export const frameCsp = (assets) => [
    "default-src 'none'",
    `script-src ${assets}`,
    `style-src ${assets}`,
    `font-src ${assets}`,
    `img-src ${assets} data:`,
    "form-action 'none'",
    "base-uri 'none'",
    // Also on dist/ itself, so a file opened in its own tab is still sandboxed.
    `sandbox ${FRAME_SANDBOX}`,
].join("; ");
const VAR = /^--[a-z0-9-]+$/;
export function applyTheme(theme, el = document.documentElement) {
    el.style.colorScheme = theme.scheme;
    el.classList.toggle("dark", theme.scheme === "dark");
    for (const [k, v] of Object.entries(theme.vars))
        if (VAR.test(k))
            el.style.setProperty(k, v);
}
// Builds the context over a port; split from defineUI so a test can drive it with a MessageChannel.
export function connect(init, port) {
    let next = 0;
    const pending = new Map();
    const routes = new Set();
    const locales = new Set();
    const post = (m) => port.postMessage(m);
    const request = (r) => new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve: resolve, reject });
        post({ type: "request", id, ...r });
    });
    const ctx = {
        fn: (name, input = {}) => request({ op: "fn", name, input }),
        path: init.path,
        locale: init.locale,
        t: translator(init.messages, init.locale),
        brand: init.brand,
        user: init.user,
        area: init.area,
        teamId: init.teamId,
        can: (p) => init.permissions.includes(p),
        navigate: (path, opts) => {
            post({ type: "navigate", path, replace: !!opts?.replace, panel: !!opts?.panel });
            if (opts?.panel)
                return;
            ctx.path = path;
            for (const cb of routes)
                cb(path);
        },
        onRoute: (cb) => {
            routes.add(cb);
            return () => routes.delete(cb);
        },
        onLocale: (cb) => {
            locales.add(cb);
            return () => locales.delete(cb);
        },
        toast: (message, kind = "info") => post({ type: "toast", kind, message }),
        confirm: (confirm) => request({ op: "confirm", confirm }),
        openExternal: (url) => post({ type: "open", url }),
        copy: (text) => request({ op: "copy", text }),
        download: (name, data, mime = "application/octet-stream") => post({ type: "download", name, mime, data }),
        requestDestination: (purpose, url) => request({ op: "destination", purpose, url }),
    };
    port.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === "theme")
            applyTheme(m.theme);
        else if (m.type === "locale") {
            ctx.locale = m.locale;
            ctx.t = translator(m.messages, m.locale);
            document.documentElement.lang = m.locale;
            for (const cb of locales)
                cb(m.locale, ctx.t);
        }
        else if (m.type === "route") {
            ctx.path = m.path;
            for (const cb of routes)
                cb(m.path);
        }
        else if (m.type === "result") {
            const p = pending.get(m.id);
            pending.delete(m.id);
            if (m.ok)
                p?.resolve(m.value);
            else
                p?.reject(DeploError.from(m.error));
        }
    };
    return ctx;
}
// The Shell sizes the frame to its content and animates the change, so the page never scrolls.
function reportHeight(port) {
    let last = 0;
    new ResizeObserver(() => {
        const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
        if (height !== last)
            port.postMessage({ type: "resize", height });
        last = height;
    }).observe(document.documentElement);
}
// Waits for the Shell's init, then mounts into document.body; the token never reaches this frame.
export function defineUI(ui) {
    const onInit = (e) => {
        const msg = e.data;
        const port = e.ports[0];
        if (e.source !== window.parent || msg?.type !== "deplo:init" || msg.v !== 2 || !port)
            return;
        window.removeEventListener("message", onInit);
        applyTheme(msg.theme);
        document.documentElement.lang = msg.locale;
        const ctx = connect(msg, port);
        reportHeight(port);
        void ui.mount(document.body, ctx);
    };
    window.addEventListener("message", onInit);
}
