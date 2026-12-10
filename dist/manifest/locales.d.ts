import type { Manifest } from "./schema.js";
export declare const LOCALES: readonly ["en", "it", "es", "de", "fr", "pt-BR"];
export type Locale = (typeof LOCALES)[number];
export declare function manifestKeys(m: Manifest): Set<string>;
export declare const placeholders: (s: string) => Set<string>;
export declare function localeProblems(m: Manifest, files: Map<string, unknown>): string[];
