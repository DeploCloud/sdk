import { type Runtime } from "./index.js";
export declare const QUICKJS_VERSION = "0.18.0";
export declare const QUICKJS_SHA256 = "2c218412cb8b17e46ee91bea7556ec38f5b9b6bd6312fddd3ceeed14aa71eaaa";
export declare function bootstrapPrelude(): Promise<string>;
export declare function buildPrelude(bootstrap: string): Promise<string>;
export declare function linkWorker(code: Uint8Array): Promise<string>;
export declare function quickjsRuntime(): Runtime & {
    logs(slug: string): string[];
};
