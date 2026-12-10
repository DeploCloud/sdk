import type { Badge, Core, DecisionLog, Installation, Run } from "./types.js";
export interface Invocation {
    installation: Installation;
    run: Run;
    user: {
        id: string;
        permission: string;
    } | null;
    approved: Record<string, string[]>;
    settings: Record<string, string | null>;
}
export interface JudgeDeps {
    core: Core;
    log: DecisionLog;
    overQuota(inv: Invocation): Promise<boolean>;
}
export declare class Decision {
    readonly kind: "core" | "host";
    readonly action: string;
    readonly input: unknown;
    readonly badge: Badge;
    constructor(token: symbol, kind: "core" | "host", action: string, input: unknown, badge: Badge);
}
export declare function destinationAllowed(inv: Invocation, raw: string): boolean;
export declare function judge(deps: JudgeDeps, inv: Invocation, name: string, input: unknown): Promise<Decision>;
export declare function deadline<T>(work: () => T | Promise<T>, ms: number, what: string): Promise<T>;
export type HostHandlers = Record<string, (input: never, inv: Invocation) => unknown>;
export declare function execute(d: Decision, core: Core, host: HostHandlers, inv: Invocation, actionMs?: number): Promise<unknown>;
