/** The points of Deplo's own pages an extension can draw in, declared as `ui.slot: <slot>`. */
export const SLOTS = [
  /** Beside one app, on its page. */
  "app.sidebar",
] as const;
export type SlotName = (typeof SLOTS)[number];

/** The second argument of a worker's `functions`: the person whose click runs it. */
export interface Caller {
  userId: string;
  name: string;
  /** The permissions of this extension, `ext.<slug>.*`, that they hold. */
  permissions: string[];
}

/** What a worker's `webhooks` handler receives: the request as it came, never judged by its sender. */
export interface WebhookRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Names in lower case; cookies and the credentials of Deplo's own proxy are left out. */
  headers: Record<string, string>;
  query: Record<string, string>;
  /** The body as UTF-8 text, at most 256 KB. */
  body: string;
  /** Only on a public webhook: what follows its id in the address, with no leading slash. */
  path?: string;
  /** Only on a public webhook: the caller's address, as Deplo saw it. */
  ip?: string | null;
}
