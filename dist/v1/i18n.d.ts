export type Params = Record<string, string | number>;
export declare function format(message: string, params?: Params, locale?: string): string;
export type Translate = (key: string, params?: Params) => string;
export declare const translator: (messages: Record<string, string>, locale: string) => Translate;
