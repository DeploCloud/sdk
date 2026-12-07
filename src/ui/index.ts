import { createClient, type DeploClient } from "../v1/client.js";

export type { ActionName } from "../v1/catalog.js";
export type { DeploClient } from "../v1/client.js";
export { DeploError, ERROR_CODES, type ErrorCode } from "../v1/errors.js";
export type * from "../v1/types.js";

// Messages between the page and the Shell, over the MessagePort the Shell hands over at init.
export type ShellMessage =
  | { type: "deplo:init"; v: 1; path: string; theme: Theme }
  | { type: "theme"; theme: Theme }
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: { code: string; message: string } };
export type PageMessage = { type: "call"; id: number; action: string; input: unknown };

export interface Theme {
  scheme: "light" | "dark";
  vars: Record<string, string>;
}

export interface UIContext {
  deplo: DeploClient;
  // The page path inside the extension, one of manifest ui.pages.
  path: string;
}

export interface UIDefinition {
  mount(root: HTMLElement, ctx: UIContext): void | Promise<void>;
}

const VAR = /^--[a-z0-9-]+$/;

export function applyTheme(theme: Theme, el: HTMLElement = document.documentElement): void {
  el.style.colorScheme = theme.scheme;
  for (const [k, v] of Object.entries(theme.vars)) if (VAR.test(k)) el.style.setProperty(k, v);
}

// Waits for the Shell's init, then mounts into document.body; the token never reaches this frame.
export function defineUI(ui: UIDefinition): void {
  const onInit = (e: MessageEvent) => {
    const msg = e.data as ShellMessage;
    const port = e.ports[0];
    if (e.source !== window.parent || msg?.type !== "deplo:init" || msg.v !== 1 || !port) return;
    window.removeEventListener("message", onInit);

    let next = 0;
    const pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
    port.onmessage = (ev: MessageEvent<ShellMessage>) => {
      const m = ev.data;
      if (m.type === "theme") applyTheme(m.theme);
      if (m.type !== "result") return;
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.ok) p?.resolve(m.value);
      else p?.reject(m.error);
    };
    const deplo = createClient(
      (action, input) =>
        new Promise((resolve, reject) => {
          const id = ++next;
          pending.set(id, { resolve, reject });
          port.postMessage({ type: "call", id, action, input } satisfies PageMessage);
        }),
    );
    applyTheme(msg.theme);
    void ui.mount(document.body, { deplo, path: msg.path });
  };
  window.addEventListener("message", onInit);
}
