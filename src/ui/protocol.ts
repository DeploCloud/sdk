// The messages between an extension page (in its sandboxed iframe) and Deplo's Shell.
// Deplo imports these types too, so both sides change together.

/** Bumped on any change a page or a Shell of the other version would misread. */
export const PROTOCOL_VERSION = 1;

/** The fixed codes a call can fail with; the message that comes with them is not part of the contract. */
export const ERROR_CODES = [
  "NOT_FOUND",
  "FORBIDDEN",
  "BAD_INPUT",
  "CONFLICT",
  "RATE_LIMITED",
  "UNAVAILABLE",
  "INTERNAL",
  "TIMEOUT",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** The CSS variables the Shell sends, named as in Deplo's app/globals.css. */
export const THEME_VARIABLES = [
  "--radius",
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--destructive-foreground",
  "--success",
  "--warning",
  "--info",
  "--border",
  "--input",
  "--ring",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
] as const;
export type ThemeVariable = (typeof THEME_VARIABLES)[number];

export interface Theme {
  mode: "light" | "dark";
  vars: Partial<Record<ThemeVariable, string>>;
}

/** The Deplo instance the page runs in. */
export interface Brand {
  name: string;
  logoUrl?: string;
}

/** Page to `window.parent`, once, with a MessagePort as the only transferable. */
export interface ConnectMessage {
  type: "deplo.connect";
  v: typeof PROTOCOL_VERSION;
}

/** Shell to page, first on the port: everything the page needs before it renders. */
export interface InitMessage {
  type: "init";
  v: typeof PROTOCOL_VERSION;
  lang: string;
  theme: Theme;
  brand: Brand;
  /** The package's locales/<lang>.json, as the Shell picked it. */
  messages: Record<string, string>;
  /** The app whose page the person came from, when a slot opened this one. */
  appId?: string;
  /** The query of the panel's address that shows the page; an older Deplo does not send it. */
  query?: Record<string, string>;
  /** This Deplo draws the list of a page's `<select>`; an older one does not say. */
  dropdowns?: true;
}

/** Page to Shell: run one of the extension's own functions, as the user who opened the page. */
export interface CallMessage {
  type: "call";
  id: number;
  fn: string;
  input: unknown;
}

/** Page to Shell: show another page of this extension, one its manifest declares. */
export interface NavigateMessage {
  type: "navigate";
  path: string;
}

export const DOWNLOAD_TYPES = ["text/plain", "application/json", "text/csv"] as const;
/** The most a page hands over in one file, in bytes of UTF-8. */
export const MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024;

export interface DownloadFile {
  /** A file name, with no path. */
  name: string;
  type: (typeof DOWNLOAD_TYPES)[number];
  text: string;
}

/**
 * Page to Shell, only after a gesture: save this file. The page's own checks bind nobody: the Shell
 * checks the gesture and `isDownload` again.
 */
export interface DownloadMessage {
  type: "download";
  file: DownloadFile;
}

/** Page to Shell, only after a gesture: show this page of the panel. The Shell checks the gesture and `isPanelPath` again. */
export interface OpenMessage {
  type: "open";
  path: string;
}

export function isDownload(v: unknown): v is DownloadFile {
  const { name, type, text } = (v ?? {}) as Record<string, unknown>;
  return (
    typeof name === "string" &&
    /^[^/\\\p{Cc}]{1,200}$/u.test(name) &&
    (DOWNLOAD_TYPES as readonly unknown[]).includes(type) &&
    typeof text === "string" &&
    text.length <= MAX_DOWNLOAD_BYTES &&
    new TextEncoder().encode(text).length <= MAX_DOWNLOAD_BYTES
  );
}

/** A path inside the panel: one leading slash, and nothing a browser could read as another host. */
export function isPanelPath(v: unknown): v is string {
  return (
    typeof v === "string" && /^\/[^\\\p{Cc}]*$/u.test(v) && !v.includes("//") && v.length <= 2048
  );
}

export interface DropdownOption {
  label: string;
  disabled?: boolean;
  /** The label of its `<optgroup>`. */
  group?: string;
}

/** Page to Shell: open Deplo's own dropdown at `rect`, in the page's viewport. The answer is a `result`. */
export interface DropdownMessage {
  type: "dropdown";
  id: number;
  options: DropdownOption[];
  /** Index in `options`; -1 when none is. */
  selected: number;
  label: string;
  rect: { x: number; y: number; width: number; height: number };
}

/** Shell to page: the answer to the call or the dropdown with the same id; for a dropdown, the index picked or null. */
export type ResultMessage =
  | { type: "result"; id: number; ok: true; value: unknown }
  | { type: "result"; id: number; ok: false; error: { code: ErrorCode; message: string } };

/** Shell to page: the user switched theme. */
export interface ThemeMessage {
  type: "theme";
  theme: Theme;
}

export type PageMessage =
  CallMessage | NavigateMessage | DownloadMessage | OpenMessage | DropdownMessage;
export type ShellMessage = InitMessage | ResultMessage | ThemeMessage;
