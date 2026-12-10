import type { Fetch } from "../host/egress.js";
import type { Brand } from "../ui/index.js";
import type { HostOps } from "./ops.js";
export interface Person {
    id: string;
    name: string;
    locale: string;
    admin: boolean;
    teams: {
        id: string;
        name: string;
        rank: string;
    }[];
}
export interface FrontOptions {
    ops: HostOps;
    deploUrl: string;
    publicUrl: string;
    secret: string;
    brand: Brand;
    fetch?: Fetch;
    devPerson?: Person;
}
export declare function front(o: FrontOptions): (req: Request, ip: string) => Promise<Response>;
