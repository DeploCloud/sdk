import { type Brand, FRAME_SANDBOX, frameCsp, type Init, type Theme } from "../ui/index.js";
import type { Caller, Host } from "./host.js";
import type { Installation } from "./types.js";
export { FRAME_SANDBOX, frameCsp };
export declare const CONTEXT_TTL_MS: number;
export interface ContextClaims {
    slug: string;
    userId: string;
    teamId: string | null;
    exp: number;
}
export declare function mintContext(key: string, c: Omit<ContextClaims, "exp">, now?: number): string;
export declare function readContext(key: string, token: string, now?: number): ContextClaims;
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
export declare function heldPermissions(host: Host, i: Installation, userId: string, teamId: string | null): Promise<string[]>;
export declare function navigation(host: Host, area: "team" | "instance", userId: string, teamId: string | null): Promise<NavEntry[]>;
export declare function landing(host: Host, userId: string): Promise<string | null>;
export declare function initFor(host: Host, slug: string, path: string, caller: Caller & {
    locale: string;
}, look: {
    theme: Theme;
    brand: Brand;
}): Promise<Init>;
export declare function asset(host: Host, slug: string, path: string, assetsOrigin: string): Promise<{
    body: Uint8Array<ArrayBufferLike>;
    headers: {
        "content-type": string;
        "content-security-policy": string;
        "x-content-type-options": string;
        "cache-control": string;
        "access-control-allow-origin": string;
    };
}>;
export declare function frameDocument(host: Host, slug: string, assetsBase: string): Promise<{
    body: string;
    headers: {
        "content-type": string;
        "content-security-policy": string;
        "x-content-type-options": string;
        "cache-control": string;
    };
}>;
