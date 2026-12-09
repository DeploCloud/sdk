import { DeploError } from "./errors.js";
import type {
  ActionInput,
  ActionOutput,
  AnyAction,
  DbOp,
  FetchRequest,
  FetchResponse,
  HostCalls,
  InstanceInfo,
  Row,
  Select,
  TypedActions,
  Where,
} from "./types.js";

export type Transport = (action: string, input: unknown) => Promise<unknown>;

type Fn<A extends keyof TypedActions> = (
  input: TypedActions[A]["input"],
) => Promise<TypedActions[A]["output"]>;

export interface Table<R extends Row> {
  select(q?: Select<R>): Promise<R[]>;
  first(where: Where<R>): Promise<R | null>;
  count(where?: Where<R>): Promise<number>;
  // Columns left out take their default, or null; Deplo refuses a missing required one.
  insert(rows: Partial<R> | Partial<R>[]): Promise<number>;
  update(where: Where<R>, set: Partial<R>): Promise<number>;
  delete(where: Where<R>): Promise<number>;
}

export interface DeploClient {
  call<A extends AnyAction>(action: A, input?: ActionInput<A>): Promise<ActionOutput<A>>;
  apps: { list: Fn<"apps.list">; read: Fn<"apps.read">; restart: Fn<"apps.restart"> };
  logs: { read: Fn<"logs.read"> };
  db: {
    table<R extends Row>(name: string): Table<R>;
    // All or nothing: a failing op rolls the batch back.
    batch(ops: DbOp[]): Promise<number[]>;
  };
  // The Impostazioni a person set in Deplo; read only, secrets in clear.
  settings(): Promise<Record<string, string | null>>;
  fetch(req: FetchRequest): Promise<FetchResponse>;
  crypto: {
    random(bytes?: number): Promise<string>;
    sha256(data: string): Promise<string>;
    hmacSha256(key: string, data: string): Promise<string>;
  };
  // locales/<lang>.json messages over English, for text the worker writes (emails).
  messages(locale: string): Promise<Record<string, string>>;
  instance(): Promise<InstanceInfo>;
}

// The worker's client: every call goes through one transport, the host's __deplo.call.
export function createClient(transport: Transport): DeploClient {
  const call = async (action: string, input: unknown = {}) => {
    try {
      return await transport(action, input);
    } catch (e) {
      throw DeploError.from(e);
    }
  };
  const host = <K extends keyof HostCalls>(k: K, input: HostCalls[K]["input"]) =>
    call(k, input) as Promise<HostCalls[K]["output"]>;
  const fn =
    <A extends keyof TypedActions>(a: A): Fn<A> =>
    (input) =>
      call(a, input) as Promise<TypedActions[A]["output"]>;
  const table = <R extends Row>(name: string): Table<R> => ({
    select: (q = {}) => host("db.select", { table: name, ...(q as Select<Row>) }) as Promise<R[]>,
    first: async (where) =>
      ((await host("db.select", { table: name, where: where as Where<Row>, limit: 1 }))[0] as R) ??
      null,
    count: async (where) =>
      (await host("db.count", { table: name, where: where as Where<Row> })).count,
    insert: async (rows) =>
      (
        await host("db.insert", {
          table: name,
          rows: (Array.isArray(rows) ? rows : [rows]) as Row[],
        })
      ).count,
    update: async (where, set) =>
      (await host("db.update", { table: name, where: where as Where<Row>, set: set as Row })).count,
    delete: async (where) =>
      (await host("db.delete", { table: name, where: where as Where<Row> })).count,
  });
  return {
    call: (action, input) => call(action, input) as never,
    apps: { list: fn("apps.list"), read: fn("apps.read"), restart: fn("apps.restart") },
    logs: { read: fn("logs.read") },
    db: { table, batch: async (ops) => (await host("db.batch", { ops })).counts },
    settings: () => host("settings.read", {}),
    fetch: (req) => host("net.fetch", req),
    crypto: {
      random: async (bytes = 24) => (await host("crypto.random", { bytes })).base64url,
      sha256: async (data) => (await host("crypto.sha256", { data })).hex,
      hmacSha256: async (key, data) => (await host("crypto.hmac", { key, data })).hex,
    },
    messages: (locale) => host("locale.messages", { locale }),
    instance: () => host("instance.info", {}),
  };
}
