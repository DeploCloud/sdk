import { type Translate } from "../v1/i18n.js";
export { DeploError, ERROR_CODES, type ErrorCode } from "../v1/errors.js";
export { format, type Params, type Translate, translator } from "../v1/i18n.js";
export declare const FRAME_SANDBOX = "allow-scripts allow-forms";
export declare const frameCsp: (assets: string) => string;
export interface Theme {
    scheme: "light" | "dark";
    vars: Record<string, string>;
}
export interface Brand {
    name: string;
    logoUrl: string | null;
}
export interface Init {
    type: "deplo:init";
    v: 2;
    path: string;
    theme: Theme;
    locale: string;
    messages: Record<string, string>;
    brand: Brand;
    user: {
        id: string;
        name: string;
    };
    permissions: string[];
    area: "team" | "instance";
    teamId: string | null;
}
export type ShellMessage = {
    type: "theme";
    theme: Theme;
} | {
    type: "locale";
    locale: string;
    messages: Record<string, string>;
} | {
    type: "route";
    path: string;
} | {
    type: "result";
    id: number;
    ok: true;
    value: unknown;
} | {
    type: "result";
    id: number;
    ok: false;
    error: {
        code: string;
        message: string;
    };
};
export interface ConfirmRequest {
    title: string;
    body?: string;
    confirmLabel: string;
    destructive?: boolean;
}
export type PageRequest = {
    op: "fn";
    name: string;
    input: unknown;
} | {
    op: "confirm";
    confirm: ConfirmRequest;
} | {
    op: "copy";
    text: string;
} | {
    op: "destination";
    purpose: string;
    url: string;
};
export type PageMessage = ({
    type: "request";
    id: number;
} & PageRequest) | {
    type: "navigate";
    path: string;
    replace: boolean;
    panel: boolean;
} | {
    type: "resize";
    height: number;
} | {
    type: "toast";
    kind: "success" | "error" | "info";
    message: string;
} | {
    type: "open";
    url: string;
} | {
    type: "download";
    name: string;
    mime: string;
    data: string;
};
export interface UIContext {
    fn<T = unknown>(name: string, input?: unknown): Promise<T>;
    path: string;
    locale: string;
    t: Translate;
    brand: Brand;
    user: Init["user"];
    area: Init["area"];
    teamId: string | null;
    can(permission: string): boolean;
    navigate(path: string, opts?: {
        replace?: boolean;
        panel?: boolean;
    }): void;
    onRoute(cb: (path: string) => void): () => void;
    onLocale(cb: (locale: string, t: Translate) => void): () => void;
    toast(message: string, kind?: "success" | "error" | "info"): void;
    confirm(req: ConfirmRequest): Promise<boolean>;
    openExternal(url: string): void;
    copy(text: string): Promise<void>;
    download(name: string, data: string, mime?: string): void;
    requestDestination(purpose: string, url: string): Promise<{
        id: string;
        url: string;
    }>;
}
export interface UIDefinition {
    mount(root: HTMLElement, ctx: UIContext): void | Promise<void>;
}
export declare function applyTheme(theme: Theme, el?: HTMLElement): void;
export declare function connect(init: Init, port: MessagePort): UIContext;
export declare function defineUI(ui: UIDefinition): void;
