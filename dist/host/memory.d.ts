import { type DbSchema } from "../manifest/db.js";
import type { Row, Where } from "../v1/types.js";
import type { DecisionLog, DecisionRow, ExtStore, HostStore, Run } from "./types.js";
export declare const MAX_LIMIT = 200;
export declare function matches(row: Row, where: Where<Row> | undefined): boolean;
export declare function memoryExtStore(initial: DbSchema | null): ExtStore & {
    tables: Map<string, Row[]>;
};
export declare function memoryLog(): DecisionLog & {
    rows: DecisionRow[];
    all: Run[];
};
export declare function memoryHostStore(): Omit<HostStore, "log" | "ext"> & {
    log: ReturnType<typeof memoryLog>;
    ext(slug: string, db: DbSchema | null): ReturnType<typeof memoryExtStore>;
};
