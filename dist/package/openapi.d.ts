import type { Manifest } from "../manifest/schema.js";
import type { RouteHandler } from "../worker/index.js";
type Json = Record<string, unknown>;
export declare function openApi(m: Manifest, routes?: Record<string, RouteHandler>): Json | null;
export {};
