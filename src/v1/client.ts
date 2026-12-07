import type { ActionName } from "./catalog.js";
import { DeploError } from "./errors.js";
import type { ActionInput, ActionOutput, TypedActions } from "./types.js";

export type Transport = (action: string, input: unknown) => Promise<unknown>;

type Fn<A extends keyof TypedActions> = (
  input: TypedActions[A]["input"],
) => Promise<TypedActions[A]["output"]>;

export interface DeploClient {
  call<A extends ActionName>(action: A, input?: ActionInput<A>): Promise<ActionOutput<A>>;
  apps: { list: Fn<"apps.list">; read: Fn<"apps.read">; restart: Fn<"apps.restart"> };
  logs: { read: Fn<"logs.read"> };
}

// One client for both channels: the worker bridge and the UI port only differ in transport.
export function createClient(transport: Transport): DeploClient {
  const call = async (action: string, input: unknown = {}) => {
    try {
      return await transport(action, input);
    } catch (e) {
      throw DeploError.from(e);
    }
  };
  const fn =
    <A extends keyof TypedActions>(a: A): Fn<A> =>
    (input) =>
      call(a, input) as Promise<TypedActions[A]["output"]>;
  return {
    call: (action, input) => call(action, input) as never,
    apps: { list: fn("apps.list"), read: fn("apps.read"), restart: fn("apps.restart") },
    logs: { read: fn("logs.read") },
  };
}
