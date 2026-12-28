import { drawDropdowns } from "./dropdown.js";
import {
  type Brand,
  type CallMessage,
  type ConnectMessage,
  type DownloadFile,
  type DownloadMessage,
  type DropdownMessage,
  type ErrorCode,
  type InitMessage,
  isDownload,
  isPanelPath,
  MAX_DOWNLOAD_BYTES,
  type NavigateMessage,
  type OpenMessage,
  PROTOCOL_VERSION,
  type ShellMessage,
  type Theme,
} from "./protocol.js";

export * from "./protocol.js";

const CONNECT_TIMEOUT_MS = 10_000;
// Above the worker's own 10 s limit, so a slow function fails as Deplo reports it, not here.
const CALL_TIMEOUT_MS = 30_000;
const CSS_VAR = /^--[a-z0-9-]+$/;

/** A refused or failed call, or a page opened outside Deplo; `code` is the stable part. */
export class DeploError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DeploError";
  }
}

export interface UI {
  readonly lang: string;
  /** The current theme, already applied to the document. */
  readonly theme: Theme;
  readonly brand: Brand;
  /** The app whose page the person came from, when a slot opened this page. */
  readonly appId?: string;
  /** The deployment or the database, when that is what the slot was on. */
  readonly deploymentId?: string;
  readonly databaseId?: string;
  /** The query of the panel's address, `?customer=u_1` as `{ customer: "u_1" }`; empty when there is none. */
  readonly query: Record<string, string>;
  /** The message for `key` in the user's language, `{name}` replaced from `vars`; the key itself when missing. */
  t(key: string, vars?: Record<string, string | number>): string;
  /** Runs one of this extension's functions; rejects with a DeploError. */
  call<T = unknown>(fn: string, input?: unknown): Promise<T>;
  /** Shows another page of this extension: `path` is one of the manifest's ui.pages. */
  navigate(path: string): void;
  /** Saves a file of at most 5 MB. Only right after the person's click or key; throws a DeploError otherwise. */
  download(file: DownloadFile): void;
  /** Leaves for a page of the panel, such as "/settings". Only right after a click or key, as `download`. */
  open(path: string): void;
  /** Called after each theme change is applied; returns the unsubscribe. */
  onTheme(listener: (theme: Theme) => void): () => void;
}

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(theme.vars))
    if (CSS_VAR.test(name) && typeof value === "string") root.style.setProperty(name, value);
  root.style.colorScheme = theme.mode;
  root.classList.toggle("dark", theme.mode === "dark");
}

// A mistake is told here, at once; the Shell, which trusts no page, checks it all again.
function checkGesture(): void {
  if (navigator.userActivation?.isActive === false)
    throw new DeploError("FORBIDDEN", "only right after a click or a key of the person");
}

/** Connects the page to Deplo's Shell; resolves once the Shell has sent the language, theme and messages. */
export function defineUI(): Promise<UI> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || window.parent === window) {
      reject(new DeploError("UNAVAILABLE", "the page is not running inside Deplo"));
      return;
    }
    const { port1, port2 } = new MessageChannel();
    const pending = new Map<number, (m: ShellMessage & { type: "result" }) => void>();
    const listeners = new Set<(theme: Theme) => void>();
    let nextId = 1;
    let ui: (UI & { theme: Theme }) | undefined;

    const timer = setTimeout(() => {
      port1.close();
      reject(new DeploError("UNAVAILABLE", "Deplo did not answer the page"));
    }, CONNECT_TIMEOUT_MS);

    port1.onmessage = ({ data }: MessageEvent<ShellMessage>) => {
      if (data.type === "result") pending.get(data.id)?.(data);
      else if (data.type === "theme" && ui) {
        ui.theme = data.theme;
        applyTheme(data.theme);
        for (const l of listeners) l(data.theme);
      } else if (data.type === "init" && !ui) {
        clearTimeout(timer);
        if (data.v !== PROTOCOL_VERSION) {
          port1.close();
          reject(new DeploError("UNAVAILABLE", `Deplo speaks page protocol v${data.v}`));
          return;
        }
        applyTheme(data.theme);
        document.documentElement.lang = data.lang;
        ui = makeUI(data);
        if (data.dropdowns)
          drawDropdowns(
            (message) =>
              new Promise((done) => {
                const id = nextId++;
                pending.set(id, (r) => {
                  pending.delete(id);
                  done(r.ok ? r.value : null);
                });
                port1.postMessage({ type: "dropdown", id, ...message } satisfies DropdownMessage);
              }),
          );
        resolve(ui);
      }
    };

    const makeUI = ({
      lang,
      theme,
      brand,
      messages,
      appId,
      deploymentId,
      databaseId,
      query = {},
    }: InitMessage): UI & { theme: Theme } => ({
      lang,
      theme,
      brand,
      appId,
      deploymentId,
      databaseId,
      query,
      t: (key, vars = {}) =>
        (messages[key] ?? key).replace(/\{(\w+)\}/g, (all, name: string) =>
          name in vars ? String(vars[name]) : all,
        ),
      call: <T>(fn: string, input: unknown = {}) =>
        new Promise<T>((done, fail) => {
          const id = nextId++;
          const timeout = setTimeout(() => {
            pending.delete(id);
            fail(new DeploError("TIMEOUT", `${fn} did not answer in time`));
          }, CALL_TIMEOUT_MS);
          pending.set(id, (r) => {
            clearTimeout(timeout);
            pending.delete(id);
            if (r.ok) done(r.value as T);
            else fail(new DeploError(r.error.code, r.error.message));
          });
          port1.postMessage({ type: "call", id, fn, input } satisfies CallMessage);
        }),
      navigate: (path) => port1.postMessage({ type: "navigate", path } satisfies NavigateMessage),
      download: ({ name, type, text }) => {
        const file = { name, type, text };
        if (!isDownload(file))
          throw new DeploError(
            "BAD_INPUT",
            `a download needs one of DOWNLOAD_TYPES, a file name that ends as its type and at most ${MAX_DOWNLOAD_BYTES} bytes`,
          );
        checkGesture();
        port1.postMessage({ type: "download", file } satisfies DownloadMessage);
      },
      open: (path) => {
        if (!isPanelPath(path))
          throw new DeploError(
            "BAD_INPUT",
            'not a page of the panel: it starts with one "/", has no "//" or "\\" even in its query, and is not under "/api"',
          );
        checkGesture();
        port1.postMessage({ type: "open", path } satisfies OpenMessage);
      },
      onTheme: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });

    const connect: ConnectMessage = { type: "deplo.connect", v: PROTOCOL_VERSION };
    // The sandboxed page cannot know Deplo's origin, and the message carries nothing secret.
    window.parent.postMessage(connect, "*", [port2]);
  });
}
