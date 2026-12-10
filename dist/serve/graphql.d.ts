import type { Fetch } from "../host/egress.js";
export type Gql = <T = Record<string, unknown>>(query: string, variables?: Record<string, unknown>, teamId?: string) => Promise<T>;
export declare function deploGraphql(url: string, token: string, f?: Fetch): Gql;
export declare const lit: (v: string) => string;
export declare function shapes(gql: Gql): <T>(key: string, variants: [string, Record<string, unknown>?][], teamId?: string) => Promise<T>;
