import type { Manifest } from "../manifest/schema.js";
export interface Grant {
    says: string;
    details: string[];
    sensitive: boolean;
}
export declare function describeGrants(m: Manifest): Grant[];
export declare function addedPermissions(from: Manifest, to: Manifest): string[];
