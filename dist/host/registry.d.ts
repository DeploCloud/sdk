import { type DbSchema } from "../manifest/db.js";
import { type PROFILES } from "../v1/catalog.js";
import type { Sealer } from "./seal.js";
import type { HostStore, Installation, Source } from "./types.js";
export interface Profile {
    name: (typeof PROFILES)[number];
    extensions: {
        slug: string;
        version: string;
        sha256: string;
    }[];
}
export interface RegistryDeps {
    store: HostStore;
    trustedKeys: readonly string[];
    deploVersion: string;
    sealer: Sealer;
    beforeDdl?(i: Installation, next: DbSchema | null, prev: DbSchema | null, by: string | null): Promise<void>;
}
export declare const DEFAULT_QUOTA_MB = 25;
export declare const MAX_QUOTA_MB = 100;
export declare function cmpSemver(a: string, b: string): number;
export declare function createRegistry(deps: RegistryDeps): {
    get: (slug: string) => Promise<Installation | null>;
    list(): Promise<Installation[]>;
    files(slug: string): Promise<Map<string, Uint8Array>>;
    install: (zip: Uint8Array, source?: Exclude<Source, "profile">, by?: string | null) => Promise<Installation>;
    update: (zip: Uint8Array, source?: Source, by?: string | null) => Promise<Installation>;
    confirm(slug: string, by?: string | null): Promise<Installation>;
    uninstall(slug: string): Promise<void>;
    preinstall(profile: Profile, packages: Uint8Array[]): Promise<Installation[]>;
    profile: () => Promise<Profile | null>;
    setTeams(slug: string, teams: Installation["teams"]): Promise<void>;
    setQuota(slug: string, quotaMb: number): Promise<void>;
    setState(slug: string, state: Installation["state"]): Promise<void>;
    writeSettings(slug: string, values: Record<string, string | null>): Promise<void>;
    settings(slug: string): Promise<Record<string, string | null>>;
    describeSettings(slug: string): Promise<{
        type: "secret" | "string" | "url";
        label: string;
        required?: boolean | undefined;
        key: string;
        value: string | null;
        set: boolean;
    }[]>;
    approve(slug: string, purpose: string, url: string): Promise<string>;
    allowPrivate(slug: string, host: string): Promise<void>;
    privateDestinations: (slug: string) => Promise<string[]>;
    approved: (slug: string) => Promise<Record<string, string[]>>;
};
export type Registry = ReturnType<typeof createRegistry>;
