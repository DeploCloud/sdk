import { type Response } from "../worker/index.js";
import type { Host } from "./host.js";
export interface Inbound {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string | null;
    ip: string;
}
export declare function matchRoute(pattern: string, path: string): Record<string, string> | null;
export declare function createInbound(host: Host, opts?: {
    perMinute?: number;
    pollMs?: number;
}): (slug: string, req: Inbound) => Promise<Response>;
