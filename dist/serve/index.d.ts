interface BunSql {
    unsafe(text: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
    begin<T>(fn: (tx: BunSql) => Promise<T>): Promise<T>;
}
interface BunApi {
    SQL: new (url: string) => BunSql;
    serve(o: {
        port: number;
        hostname: string;
        fetch(req: Request, server: {
            requestIP(r: Request): {
                address: string;
            } | null;
        }): Promise<Response>;
    }): {
        stop(): void;
    };
}
export declare const bun: () => BunApi;
export declare function runHostChild(): Promise<void>;
export declare function runServe(script: string): Promise<string>;
export {};
