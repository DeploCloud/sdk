import type { FetchRequest, FetchResponse } from "../v1/types.js";
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface EgressPolicy {
    privateAllowed: readonly string[];
    denied: readonly string[];
    resolve?: (host: string) => Promise<string[]>;
}
export declare function assertSafeOutbound(raw: string, policy: EgressPolicy): Promise<URL>;
export declare function outboundFetch(req: FetchRequest, policy: EgressPolicy, f?: Fetch): Promise<FetchResponse>;
