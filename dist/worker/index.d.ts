import { type DeploClient } from "../v1/client.js";
import type { SlotContent, SlotContext, SlotName } from "../v1/slots.js";
import type { JobState } from "../v1/types.js";
export { LOCALES, type Locale } from "../manifest/locales.js";
export type { ActionName, InstanceActionName } from "../v1/catalog.js";
export type { DeploClient, Table } from "../v1/client.js";
export { DeploError, ERROR_CODES, type ErrorCode, HTTP_STATUS } from "../v1/errors.js";
export { EVENTS, type EventName, type EventPayload } from "../v1/events.js";
export { format, type Params, type Translate, translator } from "../v1/i18n.js";
export { SLOTS, type SlotContent, type SlotContext, type SlotName } from "../v1/slots.js";
export type * from "../v1/types.js";
export declare const deplo: DeploClient;
export interface ScheduleContext {
    scheduleId: string;
    firedAt: string;
    locale: string;
}
export interface EventContext {
    event: string;
    payload: unknown;
    locale: string;
}
export interface FunctionContext {
    input: unknown;
    user: {
        id: string;
        name: string;
    };
    teamId: string | null;
    locale: string;
}
export interface RequestContext {
    method: string;
    path: string;
    params: Record<string, string>;
    query: Record<string, string>;
    headers: Record<string, string>;
    body: unknown;
    auth: {
        table: string;
        id: string;
    } | null;
    ip: string;
    receivedAt: string;
}
export interface Response {
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
}
export interface WaitFor {
    wait: {
        jobId: string;
        timeoutMs: number;
        continuation: string;
        state?: unknown;
    };
}
export interface ContinuationContext {
    request: RequestContext;
    job: JobState;
    timedOut: boolean;
    state: unknown;
}
export declare const MAX_WAIT_MS: number;
export declare const ACTION_TIMEOUT_MS = 10000;
export declare const MAX_INVOCATION_MS = 60000;
export declare const ROUTE_RATE_PER_MINUTE = 600;
export declare const MAX_BODY_BYTES: number;
export declare function waitFor(jobId: string, opts: {
    timeoutMs: number;
    continuation: string;
    state?: unknown;
}): WaitFor;
type Handler<C, R = unknown> = (ctx: C) => R | Promise<R>;
export interface Schema<T = unknown> {
    safeParse(v: unknown): {
        success: true;
        data: T;
    } | {
        success: false;
        error: {
            issues: {
                path: PropertyKey[];
                message: string;
            }[];
        };
    };
}
export interface RouteSpec<B = unknown, Q = unknown> {
    summary: string;
    description?: string;
    body?: Schema<B>;
    query?: Schema<Q>;
    responses: Record<number, Schema | null>;
}
export type RouteHandler = Handler<RequestContext, Response | WaitFor> & {
    spec?: RouteSpec;
};
export declare function route<B = unknown, Q = Record<string, string>>(spec: RouteSpec<B, Q>, handler: (ctx: RequestContext, input: () => {
    body: B;
    query: Q;
}) => Response | WaitFor | Promise<Response | WaitFor>): RouteHandler;
export interface WorkerDefinition {
    onSchedule?: Record<string, Handler<ScheduleContext>>;
    onEvent?: Record<string, Handler<EventContext>>;
    functions?: Record<string, Handler<FunctionContext>>;
    routes?: Record<string, RouteHandler>;
    continuations?: Record<string, Handler<ContinuationContext, Response>>;
    slots?: Partial<Record<SlotName, Handler<SlotContext, SlotContent>>>;
}
export declare function defineWorker<const W extends WorkerDefinition>(worker: W): W & {
    apiVersion: "v1";
};
