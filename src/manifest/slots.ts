/** What a slot holds. The sizes are what fits beside Deplo's own content: over them the call or the package is refused. */
export interface SlotShape {
  /** What a `ui.slot` call names; null for a slot the worker writes nothing in. */
  on: "appId" | "deploymentId" | "domainId" | "databaseId" | "serverId" | null;
  /** Characters of the badge's label; without it the slot has no badge. */
  label?: number;
  /** Lines of label and value. */
  rows?: number;
  /** Points of a line chart. */
  points?: number;
  /** Buttons or menu entries. */
  actions?: number;
  /** The page is what the slot is, not an optional link of its title. */
  page?: "required";
}

const shapes = {
  /** Beside the app's name, on its page and on its card in the Overview. */
  "app.badge": { on: "appId", label: 20 },
  /** A row on the app's page. */
  "app.sidebar": { on: "appId", label: 40, actions: 5 },
  /** An entry of the app's menu that opens a page inside the app. */
  "app.page": { on: "appId", page: "required" },
  /** The same in the app's settings. */
  "app.settings": { on: "appId", page: "required" },
  /** A card with a chart on the app's Monitoring. */
  "app.monitoring": { on: "appId", label: 20, points: 120 },
  /** A button above the app's domains. */
  "app.domains": { on: "appId", actions: 1 },
  /** Entries of the menu that adds a variable to the app. */
  "app.variables": { on: "appId", actions: 2 },
  /** A button above the app's logs. */
  "app.logs": { on: "appId", actions: 1 },
  /** Beside a domain's name. */
  "domain.badge": { on: "domainId", label: 20 },
  /** Beside a deployment's status, in the lists. */
  "deployment.badge": { on: "deploymentId", label: 12 },
  /** A row on a deployment's page. */
  "deployment.details": { on: "deploymentId", label: 20, rows: 4, actions: 1 },
  /** A card on a database's page. */
  "database.details": { on: "databaseId", label: 20, rows: 5, actions: 2 },
  /** A line on a server's card. */
  "server.line": { on: "serverId", label: 36 },
  /** Entries of the Overview's "Add" menu. */
  "overview.add": { on: null, actions: 2 },
  /** A tile among the channels a team can add. */
  "notifications.add": { on: null, actions: 1 },
  /** Results of the panel's search; the extension's pages are there without it. */
  search: { on: null, actions: 5 },
} as const satisfies Record<string, SlotShape>;

export type SlotName = keyof typeof shapes;
export const SLOT_SHAPES: Record<SlotName, SlotShape> = shapes;
/** The points of Deplo's own pages an extension can draw in, declared as `ui.slot: <slot>`. */
export const SLOTS = Object.keys(shapes) as [SlotName, ...SlotName[]];

/** Characters of a slot's title and of an action's label; `app.sidebar` came before them and has neither. */
export const MAX_SLOT_TITLE = 24;
export const MAX_SLOT_ACTION = 32;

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
