export declare class URLSearchParams {
    #private;
    constructor(init?: string | Record<string, string> | [string, string][], onChange?: () => void);
    get size(): number;
    get(k: string): string | null;
    getAll(k: string): string[];
    has(k: string): boolean;
    append(k: string, v: string): void;
    set(k: string, v: string): void;
    delete(k: string): void;
    sort(): void;
    forEach(f: (v: string, k: string, p: URLSearchParams) => void): void;
    keys(): ArrayIterator<string>;
    values(): ArrayIterator<string>;
    entries(): ArrayIterator<[string, string]>;
    [Symbol.iterator](): ArrayIterator<[string, string]>;
    toString(): string;
}
export declare class URL {
    #private;
    protocol: string;
    username: string;
    password: string;
    hostname: string;
    port: string;
    pathname: string;
    constructor(input: string | URL, base?: string | URL);
    get hash(): string;
    set hash(v: string);
    get search(): string;
    set search(v: string);
    get searchParams(): URLSearchParams;
    get host(): string;
    get origin(): string;
    get href(): string;
    toString(): string;
    toJSON(): string;
    static canParse(input: string, base?: string): boolean;
}
