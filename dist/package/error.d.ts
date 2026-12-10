export type CheckStep = "size" | "paths" | "checksums" | "manifest" | "locales" | "db" | "static" | "analysis";
export declare class PackageError extends Error {
    readonly step: CheckStep;
    constructor(step: CheckStep, message: string);
}
