import type { ActionInput, ActionOutput, AnyAction, DbOp, FetchRequest, FetchResponse, InstanceInfo, Row, Select, TypedActions, Where } from "./types.js";
export type Transport = (action: string, input: unknown) => Promise<unknown>;
type Fn<A extends keyof TypedActions> = (input: TypedActions[A]["input"]) => Promise<TypedActions[A]["output"]>;
export interface Table<R extends Row> {
    select(q?: Select<R>): Promise<R[]>;
    first(where: Where<R>): Promise<R | null>;
    count(where?: Where<R>): Promise<number>;
    insert(rows: Partial<R> | Partial<R>[]): Promise<number>;
    update(where: Where<R>, set: Partial<R>): Promise<number>;
    delete(where: Where<R>): Promise<number>;
}
export interface DeploClient {
    call<A extends AnyAction>(action: A, input?: ActionInput<A>): Promise<ActionOutput<A>>;
    apps: {
        list: Fn<"apps.list">;
        read: Fn<"apps.read">;
        restart: Fn<"apps.restart">;
    };
    logs: {
        read: Fn<"logs.read">;
    };
    db: {
        table<R extends Row>(name: string): Table<R>;
        batch(ops: DbOp[]): Promise<number[]>;
    };
    settings(): Promise<Record<string, string | null>>;
    fetch(req: FetchRequest): Promise<FetchResponse>;
    crypto: {
        random(bytes?: number): Promise<string>;
        sha256(data: string): Promise<string>;
        hmacSha256(key: string, data: string): Promise<string>;
    };
    messages(locale: string): Promise<Record<string, string>>;
    instance(): Promise<InstanceInfo>;
}
export declare function createClient(transport: Transport): DeploClient;
export {};
