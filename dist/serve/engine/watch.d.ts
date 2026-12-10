import type { EventName } from "../../v1/events.js";
import type { ServiceTarget, Usage } from "../../v1/types.js";
import type { EngineState } from "./state.js";
export interface Fired {
    event: EventName;
    payload: Record<string, unknown>;
}
export declare function watch(s: EngineState): {
    tick(): Promise<Fired[]>;
    usage(i: ServiceTarget & {
        period: string;
    }): Promise<Usage>;
};
