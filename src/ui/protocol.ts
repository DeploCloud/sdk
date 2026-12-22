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

export type PageMessage = CallMessage | NavigateMessage | DropdownMessage;
export type ShellMessage = InitMessage | ResultMessage | ThemeMessage;
