import { type CheckResult } from "./check.js";
export interface BuildResult extends CheckResult {
    zip: Uint8Array;
    fileName: string;
}
export declare function buildProject(root: string): Promise<BuildResult>;
export declare function buildToDisk(root: string): Promise<BuildResult & {
    path: string;
}>;
