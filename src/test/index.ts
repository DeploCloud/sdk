import {
  type ActionEntry,
  type ApprovedDestination,
  type Caller,
  type EventName,
  type EventPayload,
  FETCH_LIMITS,
  type FetchResponse,
  fetchDestination,
  type HostCallInput,
  hostInputs,
  instanceInputs,
  type Manifest,
  parseDbSchema,
  parseManifest,
  readAction,
  SLOT_SHAPES,
  STORAGE_CALLS,
  STORAGE_LIMITS,
  type StorageCall,
  storageInputs,
  type WebhookAnswer,
  type WebhookRequest,
  webhookAnswer,
  writeInputs,
} from "../manifest/index.js";
import { DeploError } from "../ui/index.js";
import { Tables } from "./tables.js";

export { DeploError };

/** What Deplo stops a run at. */
export const CALLS_PER_RUN = 100;
const TOASTS_PER_RUN = 5;
const MB = 1024 * 1024;

/** The answer of each Deplo action: a value, or a function of its input that may throw a DeploError. */
export type Answers = Record<string, unknown>;

export interface HostOptions {
  /** manifest.json, parsed. */
  manifest: unknown;
  /** What src/worker.ts exports. */
  worker?: unknown;
  /** db/schema.json, parsed. */
  db?: unknown;
  settings?: Record<string, string>;
  answers?: Answers;
  /** Sends what net.fetch is allowed to send. Without it, answers["net.fetch"] answers. */
  fetch?: typeof globalThis.fetch;
}

export interface MadeCall {
  action: string;
  input: Record<string, unknown>;
  /** The code it was refused or failed with. */
  error?: string;
}

type Badge = NonNullable<HostCallInput<"ui.slot">["badge"]>;
type Schema = { safeParse(v: unknown): { success: boolean; data?: unknown; error?: unknown } };

const crossVm = (v: unknown) => JSON.parse(JSON.stringify(v === undefined ? null : v));

/**
 * A stand-in for Deplo that runs a worker in this process: it checks permissions, inputs and
 * the calls of a run as Deplo does, keeps the storage in memory and answers from `answers`.
 * It is not the sandbox: the worker's time and memory limits do not apply here.
 */
export class FakeHost {
  /** Every call of the last run. */
  calls: MadeCall[] = [];
  readonly toasts: HostCallInput<"ui.toast">[] = [];
  /** The badge on each app, by its id. */
  readonly badges = new Map<string, Badge>();
  /** What the worker drew in every slot, by `<slot> <id of what it is on>`. */
  readonly drawn = new Map<string, Pick<HostCallInput<"ui.slot">, "badge" | "rows" | "points">>();
  /** The key-value storage. */
  readonly storage = new Map<string, unknown>();
  worker: Record<string, Record<string, (input: unknown, caller?: Caller) => unknown> | undefined>;
  settings: Record<string, string>;
  answers: Answers;
  manifest: Manifest;
  private tables = new Tables(undefined);
  private readonly send;
  private queue: Promise<unknown> = Promise.resolve();
  /** The bytes of storage the run has read. */
  private read = 0;

  constructor(o: HostOptions) {
    const m = parseManifest(o.manifest);
    if (!m.ok) throw new Error(`manifest.json is invalid:\n  ${m.errors.join("\n  ")}`);
    this.manifest = m.manifest;
    this.declare(o.db);
    this.worker = (o.worker ?? {}) as FakeHost["worker"];
    this.settings = o.settings ?? {};
    this.answers = o.answers ?? {};
    this.send = o.fetch;
  }

  /** Takes the tables of a db/schema.json, parsed: they start empty. */
  declare(db: unknown): void {
    const read = db === undefined ? null : parseDbSchema(db);
    if (read && !read.ok)
      throw new Error(`db/schema.json is invalid:\n  ${read.errors.join("\n  ")}`);
    this.tables = new Tables(read?.schema);
  }

  /** A click: runs one of the manifest's actions as a person, who holds all its permissions unless `caller` says. */
  async call<T = unknown>(
    fn: string,
    input: unknown = {},
    caller: Partial<Caller> = {},
  ): Promise<T> {
    if (!Object.hasOwn(this.manifest.actions ?? {}, fn))
      throw new DeploError("FORBIDDEN", `"${fn}" is not in the manifest's actions.`);
    const permissions = (this.manifest.user_permissions ?? []).map((p) => p.name);
    const person = { userId: "user_1", name: "Test user", permissions, ...caller };
    const { permission } = readAction(this.manifest.actions?.[fn] as ActionEntry);
    if (permission.startsWith("ext.") && !person.permissions.includes(permission))
      throw new DeploError("FORBIDDEN", `The person does not hold "${permission}".`);
    return this.run("functions", fn, input, person) as Promise<T>;
  }

  /** What one of the manifest's schedules runs. */
  async schedule<T = unknown>(id: string): Promise<T> {
    if (!this.manifest.schedules?.some((s) => s.id === id))
      throw new DeploError("NOT_FOUND", `"${id}" is not in the manifest's schedules.`);
    return this.run("schedules", id, null) as Promise<T>;
  }

  /** Delivers an event the manifest subscribes to. */
  async event(event: EventName, ids: Partial<Omit<EventPayload, "event">> = {}): Promise<void> {
    if (!this.manifest.permissions.includes(`events.subscribe: ${event}`))
      throw new DeploError("NOT_FOUND", `The manifest does not subscribe to "${event}".`);
    const none = { teamId: null, appId: null, serverId: null };
    await this.run("events", event, { event, at: new Date().toISOString(), ...none, ...ids });
  }

  /** A request to one of the manifest's webhooks: the checked answer of one with `sync`. */
  async webhook(
    id: string,
    request: Partial<WebhookRequest> = {},
  ): Promise<WebhookAnswer | undefined> {
    const declared = this.manifest.webhooks?.find((w) => w.id === id);
    if (!declared) throw new DeploError("NOT_FOUND", `"${id}" is not in the manifest's webhooks.`);
    const { path = "", ip = null, ...rest } = request;
    const answer = await this.run("webhooks", id, {
      method: "POST",
      headers: {},
      query: {},
      body: "",
      ...rest,
      ...(declared.public && { path, ip }),
    });
    if (!declared.sync) return undefined;
    const checked = webhookAnswer.safeParse(answer);
    if (!checked.success)
      throw new DeploError(
        "INTERNAL",
        `Deplo would answer 502 for webhooks["${id}"]: ${checked.error.message}`,
      );
    return checked.data;
  }

  // One run at a time, as Deplo does.
  private run(group: string, name: string, input: unknown, caller?: Caller): Promise<unknown> {
    const turn = this.queue.then(async () => {
      const handler = this.worker[group]?.[name];
      if (typeof handler !== "function")
        throw new DeploError("UNAVAILABLE", `The worker exports no ${group}["${name}"].`);
      this.calls = [];
      this.read = 0;
      const host = { call: (action: string, sent: unknown) => this.answer(action, sent, !!caller) };
      (globalThis as { __deplo?: unknown }).__deplo = host;
      return crossVm(await handler(crossVm(input), caller && crossVm(caller)));
    });
    this.queue = turn.catch(() => {});
    return turn;
  }

  private async answer(action: string, sent: unknown, click: boolean): Promise<unknown> {
    const made: MadeCall = { action, input: crossVm(sent ?? {}) };
    this.calls.push(made);
    try {
      return crossVm(await this.judged(made, click));
    } catch (e) {
      made.error = (e as { code?: string }).code ?? "INTERNAL";
      throw e;
    }
  }

  private async judged({ action, input }: MadeCall, click: boolean): Promise<unknown> {
    if (this.calls.length > CALLS_PER_RUN)
      throw new DeploError("RATE_LIMITED", `over ${CALLS_PER_RUN} calls in one run`);
    const granted = (p: string) => this.manifest.permissions.includes(p);
    const storage = Object.hasOwn(STORAGE_CALLS, action) ? (action as StorageCall) : null;
    // These two are judged by their own rule, below.
    const own = action === "settings.read" || action === "net.fetch";
    const permission =
      action === "ui.slot"
        ? `ui.slot: ${String(input.slot)}`
        : storage
          ? STORAGE_CALLS[storage]
          : action;
    if (!own && !granted(permission))
      throw new DeploError("FORBIDDEN", `The manifest does not declare "${permission}".`);

    const schemas: Record<string, Schema> = {
      ...hostInputs,
      ...storageInputs,
      ...writeInputs,
      ...instanceInputs,
    };
    const parsed = Object.hasOwn(schemas, action) ? schemas[action]?.safeParse(input) : null;
    if (parsed && !parsed.success)
      throw new DeploError("BAD_INPUT", `${action}: ${(parsed.error as Error).message}`);
    const value = (parsed?.data ?? input) as never;
    if (storage) return this.stored(storage, value);
    if (action === "settings.read") return this.setting((value as { name: string }).name);
    if (action === "net.fetch") return this.fetched(value);
    if (action === "ui.toast") {
      if (!click) throw new DeploError("BAD_INPUT", "There is no person to show a toast to.");
      if (this.calls.filter((c) => c.action === action && !c.error).length > TOASTS_PER_RUN)
        throw new DeploError("RATE_LIMITED", `over ${TOASTS_PER_RUN} toasts in one run`);
      this.toasts.push(value);
      return null;
    }
    if (action === "ui.slot") {
      const { slot, badge, rows, points, ...on } = value as HostCallInput<"ui.slot">;
      const id = on[SLOT_SHAPES[slot].on as keyof typeof on] as string;
      const drawn = badge || rows?.length || points?.length ? { badge, rows, points } : null;
      if (drawn) this.drawn.set(`${slot} ${id}`, drawn);
      else this.drawn.delete(`${slot} ${id}`);
      if (slot === "app.sidebar" && badge) this.badges.set(id, badge);
      else if (slot === "app.sidebar") this.badges.delete(id);
      return null;
    }
    if (action === "destinations.approve" && (value as { op: string }).op === "approve" && !click)
      throw new DeploError("BAD_INPUT", "only a person's click approves an address");
    return this.given(action, value);
  }

  private given(action: string, input: unknown): unknown {
    if (!Object.hasOwn(this.answers, action))
      throw new DeploError("UNAVAILABLE", `This host has no answer for "${action}": give it one.`);
    const a = this.answers[action];
    return typeof a === "function" ? a(input) : a;
  }

  private setting(name: string): string | null {
    if (!Object.hasOwn(this.manifest.settings ?? {}, name))
      throw new DeploError("BAD_INPUT", `"${name}" is not in the manifest's settings.`);
    return this.settings[name] || null;
  }

  private stored(call: StorageCall, input: never): unknown {
    if (call === "storage.read") {
      const { key } = input as { key: string };
      return this.taken([this.storage.get(key) ?? null])[0];
    }
    if (call === "storage.write") {
      const { key, value } = input as { key: string; value: unknown };
      this.storage.set(key, value);
      return null;
    }
    const answer = this.tables[call.slice("storage.".length) as "select"](input);
    return call === "storage.select" ? this.taken(answer, STORAGE_LIMITS.answerMb) : answer;
  }

  /** `rows`, if they fit in one answer and in what the run may still read. */
  private taken<T>(rows: T[], answerMb: number = STORAGE_LIMITS.runMb): T[] {
    const bytes = rows.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)), 0);
    if (this.read + bytes > STORAGE_LIMITS.runMb * MB)
      throw new DeploError("BAD_INPUT", `One run may read ${STORAGE_LIMITS.runMb} MB of storage.`);
    if (bytes > answerMb * MB)
      throw new DeploError(
        "BAD_INPUT",
        `One answer may hold ${answerMb} MB: ask for fewer rows or columns.`,
      );
    this.read += bytes;
    return rows;
  }

  private async fetched(input: HostCallInput<"net.fetch">): Promise<unknown> {
    const { permissions } = this.manifest;
    const reached = async () => {
      if (fetchDestination(permissions, input.url, this.settings)) return true;
      const known = Object.hasOwn(this.answers, "destinations.approve");
      if (!known || !permissions.includes("net.fetch.approved")) return false;
      const listed = await this.given("destinations.approve", { op: "list" });
      const origins = ((listed ?? []) as ApprovedDestination[]).map((d) => d.origin);
      return !!fetchDestination(permissions, input.url, this.settings, origins);
    };
    if (!(await reached()))
      throw new DeploError("FORBIDDEN", `The manifest does not let it reach ${input.url}.`);
    const { url, method, headers, body } = input;
    if (body !== undefined && (method === "GET" || method === "HEAD"))
      throw new DeploError("BAD_INPUT", `A ${method} request has no body.`);
    if (!this.send) return this.given("net.fetch", input);
    const res = await this.send(url, { method, headers, body, redirect: "manual" }).catch((e) => {
      throw new DeploError("UNAVAILABLE", `The request failed: ${(e as Error).message}`);
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      // Iterating yields each set-cookie apart: only get() joins them, as Deplo does.
      headers: Object.fromEntries(
        [...res.headers.keys()].map((n) => [n, res.headers.get(n) as string]),
      ),
      body: new TextDecoder().decode(bytes.subarray(0, FETCH_LIMITS.responseBytes)),
      truncated: bytes.length > FETCH_LIMITS.responseBytes,
    } satisfies FetchResponse;
  }
}
