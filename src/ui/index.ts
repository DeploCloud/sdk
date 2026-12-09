import { DeploError } from "../v1/errors.js";
import { type Translate, translator } from "../v1/i18n.js";

export { DeploError, ERROR_CODES, type ErrorCode } from "../v1/errors.js";
export { format, type Params, type Translate, translator } from "../v1/i18n.js";

// The frame the Shell puts a page in. allow-forms lets a form fire submit; form-action 'none' sends nothing.
export const FRAME_SANDBOX = "allow-scripts allow-forms";
export const frameCsp = (assets: string) =>
  [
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

export interface Theme {
  scheme: "light" | "dark";
  vars: Record<string, string>;
}

// The instance's brand (white-label): what the panel shows instead of Deplo.
export interface Brand {
  name: string;
  logoUrl: string | null;
}

export interface Init {
  type: "deplo:init";
  v: 2;
  // Any path under one of the manifest's pages: navigation inside the frame is the page's own.
  path: string;
  theme: Theme;
  locale: string;
  // locales/<locale>.json messages over locales/en.json, already merged by the Shell.
  messages: Record<string, string>;
  brand: Brand;
  user: { id: string; name: string };
  // The function permissions this person holds: cosmetic, Deplo decides every call.
  permissions: string[];
  area: "team" | "instance";
  teamId: string | null;
}

// Shell to page, over the MessagePort handed over with the init.
export type ShellMessage =
  | { type: "theme"; theme: Theme }
  | { type: "locale"; locale: string; messages: Record<string, string> }
  | { type: "route"; path: string }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: { code: string; message: string } };

export interface ConfirmRequest {
  title: string;
  body?: string;
  confirmLabel: string;
  destructive?: boolean;
}

// Page to Shell. A request gets one result back; the rest are fire and forget.
export type PageRequest =
  | { op: "fn"; name: string; input: unknown }
  | { op: "confirm"; confirm: ConfirmRequest }
  | { op: "copy"; text: string }
  // A person approves the address in a native dialog; the page never grants it to itself.
  | { op: "destination"; purpose: string; url: string };
export type PageMessage =
  | ({ type: "request"; id: number } & PageRequest)
  // panel: a page of the panel itself, such as a Settings page from instance.info().setup.
  | { type: "navigate"; path: string; replace: boolean; panel: boolean }
  | { type: "resize"; height: number }
  | { type: "toast"; kind: "success" | "error" | "info"; message: string }
  | { type: "open"; url: string }
  | { type: "download"; name: string; mime: string; data: string };

export interface UIContext {
  // Calls one of the extension's functions with this person's permission (ADR-0053 section 3).
  fn<T = unknown>(name: string, input?: unknown): Promise<T>;
  path: string;
  locale: string;
  t: Translate;
  brand: Brand;
  user: Init["user"];
  area: Init["area"];
  teamId: string | null;
  can(permission: string): boolean;
  navigate(path: string, opts?: { replace?: boolean; panel?: boolean }): void;
  // Back, forward, or a link in the panel moved the page; also fires after navigate.
  onRoute(cb: (path: string) => void): () => void;
  onLocale(cb: (locale: string, t: Translate) => void): () => void;
  toast(message: string, kind?: "success" | "error" | "info"): void;
  // A native dialog over the whole panel: a modal inside the frame would cover only the frame.
  confirm(req: ConfirmRequest): Promise<boolean>;
  openExternal(url: string): void;
  copy(text: string): Promise<void>;
  download(name: string, data: string, mime?: string): void;
  requestDestination(purpose: string, url: string): Promise<{ id: string; url: string }>;
}

export interface UIDefinition {
  mount(root: HTMLElement, ctx: UIContext): void | Promise<void>;
}

const VAR = /^--[a-z0-9-]+$/;

export function applyTheme(theme: Theme, el: HTMLElement = document.documentElement): void {
  el.style.colorScheme = theme.scheme;
  el.classList.toggle("dark", theme.scheme === "dark");
  for (const [k, v] of Object.entries(theme.vars)) if (VAR.test(k)) el.style.setProperty(k, v);
}

// Builds the context over a port; split from defineUI so a test can drive it with a MessageChannel.
export function connect(init: Init, port: MessagePort): UIContext {
  let next = 0;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
  const routes = new Set<(path: string) => void>();
  const locales = new Set<(locale: string, t: Translate) => void>();
  const post = (m: PageMessage) => port.postMessage(m);
  const request = <T>(r: PageRequest) =>
    new Promise<T>((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      post({ type: "request", id, ...r });
    });

  const ctx: UIContext = {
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
      if (opts?.panel) return;
      ctx.path = path;
      for (const cb of routes) cb(path);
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
    download: (name, data, mime = "application/octet-stream") =>
      post({ type: "download", name, mime, data }),
    requestDestination: (purpose, url) => request({ op: "destination", purpose, url }),
  };

  port.onmessage = (ev: MessageEvent<ShellMessage>) => {
    const m = ev.data;
    if (m.type === "theme") applyTheme(m.theme);
    else if (m.type === "locale") {
      ctx.locale = m.locale;
      ctx.t = translator(m.messages, m.locale);
      document.documentElement.lang = m.locale;
      for (const cb of locales) cb(m.locale, ctx.t);
    } else if (m.type === "route") {
      ctx.path = m.path;
      for (const cb of routes) cb(m.path);
    } else if (m.type === "result") {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.ok) p?.resolve(m.value);
      else p?.reject(DeploError.from(m.error));
    }
  };
  return ctx;
}

// The Shell sizes the frame to its content and animates the change, so the page never scrolls.
function reportHeight(port: MessagePort): void {
  let last = 0;
  new ResizeObserver(() => {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height !== last) port.postMessage({ type: "resize", height } satisfies PageMessage);
    last = height;
  }).observe(document.documentElement);
}

// Waits for the Shell's init, then mounts into document.body; the token never reaches this frame.
export function defineUI(ui: UIDefinition): void {
  const onInit = (e: MessageEvent) => {
    const msg = e.data as Init;
    const port = e.ports[0];
    if (e.source !== window.parent || msg?.type !== "deplo:init" || msg.v !== 2 || !port) return;
    window.removeEventListener("message", onInit);
    applyTheme(msg.theme);
    document.documentElement.lang = msg.locale;
    const ctx = connect(msg, port);
    reportHeight(port);
    void ui.mount(document.body, ctx);
  };
  window.addEventListener("message", onInit);
}
