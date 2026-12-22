/** The points of Deplo's own pages an extension can draw in, declared as `ui.slot: <slot>`. */
export const SLOTS = [
  /** Beside one app, on its page. */
  "app.sidebar",
] as const;
export type SlotName = (typeof SLOTS)[number];

/** What a worker's `webhooks` handler receives: the request as it came, never judged by its sender. */
export interface WebhookRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Names in lower case; cookies and the credentials of Deplo's own proxy are left out. */
  headers: Record<string, string>;
  query: Record<string, string>;
  /** The body as UTF-8 text, at most 256 KB. */
  body: string;
}
