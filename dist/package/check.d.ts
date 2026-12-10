import { type DbSchema } from "../manifest/db.js";
import { type Manifest } from "../manifest/schema.js";
export declare const sha256: (b: Uint8Array) => string;
export declare function checksumsFile(files: Map<string, Uint8Array>): string;
export interface CheckResult {
    manifest: Manifest;
    db: DbSchema | null;
    files: Map<string, Uint8Array>;
    signed: boolean;
}
export declare function checkPackage(zip: Uint8Array): CheckResult;
