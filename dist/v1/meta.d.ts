import type { ActionName, InstanceActionName } from "./catalog.js";
export type Reach = "resource" | "team" | "instance";
export interface ActionMeta {
    capability: string;
    reach: Reach;
    read: boolean;
    sensitive: boolean;
    alone: boolean;
    says: string;
}
export declare const ACTION_META: Record<ActionName | InstanceActionName, ActionMeta>;
export declare const HOST_CALLS: {
    readonly "db.select": {
        readonly needs: readonly ["storage.read", "storage.write"];
        readonly read: true;
    };
    readonly "db.count": {
        readonly needs: readonly ["storage.read", "storage.write"];
        readonly read: true;
    };
    readonly "db.insert": {
        readonly needs: readonly ["storage.write"];
        readonly read: false;
    };
    readonly "db.update": {
        readonly needs: readonly ["storage.write"];
        readonly read: false;
    };
    readonly "db.delete": {
        readonly needs: readonly ["storage.write"];
        readonly read: false;
    };
    readonly "db.batch": {
        readonly needs: readonly ["storage.write"];
        readonly read: false;
    };
    readonly "net.fetch": {
        readonly needs: readonly ["net.fetch", "net.fetch.configurable", "net.fetch.approved"];
        readonly read: false;
    };
    readonly "settings.read": {
        readonly needs: readonly [];
        readonly read: true;
    };
    readonly "crypto.random": {
        readonly needs: readonly [];
        readonly read: true;
    };
    readonly "crypto.sha256": {
        readonly needs: readonly [];
        readonly read: true;
    };
    readonly "crypto.hmac": {
        readonly needs: readonly [];
        readonly read: true;
    };
    readonly "locale.messages": {
        readonly needs: readonly [];
        readonly read: true;
    };
    readonly "instance.info": {
        readonly needs: readonly [];
        readonly read: true;
    };
};
export type HostCallName = keyof typeof HOST_CALLS;
export declare const NOT_ON_A_BADGE: Record<string, string>;
export declare const SENSITIVE_CAPABILITIES: Set<string>;
