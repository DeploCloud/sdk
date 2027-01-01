# @deplocloud/sdk

Build and check extensions for [Deplo](https://deplo.build): the manifest schema, the `.depx`
install checks, and the `deplo-ext` command that turns a project into a package.

> **0.x, preview.** The contract can still change between minor versions.

## Install

```sh
bun add -d @deplocloud/sdk rolldown   # rolldown only if you run deplo-ext build
```

`rolldown` is an optional peer dependency: `/manifest`, `/package`, `/ui`, `pack` and `check` work
without it, so a server that only checks packages never installs its native binary.

## Entry points

| Entry | What it gives you |
| --- | --- |
| `@deplocloud/sdk/manifest` | The strict `manifest.json` schema (`parseManifest`, `readAction`), the permission catalog names and `NEVER_GRANTED`; the `db/schema.json` schema (`parseDbSchema`, `diffDbSchema`); the inputs of every call a worker makes (`storageInputs`, `writeInputs`, `hostInputs`, `instanceInputs`); the names of `EVENTS` and `SLOTS`. |
| `@deplocloud/sdk/package` | `checkPackage(bytes, options)`: the install checks Deplo runs on a `.depx`, in order, first failure stops. `signPackage(bytes, privateKey)`: the same package, signed. |
| `@deplocloud/sdk/ui` | `defineUI()` for an extension page, and the Shell protocol types Deplo builds against. Browser only. |
| `@deplocloud/sdk/test` | `FakeHost`, a stand-in for Deplo that runs your worker in a test. |
| `deplo-ext` (bin) | The command below. |

**New in 0.15.0:** `icon` on a page of `ui.pages`, an SVG in `static/` for its entry in the menu. Without
one the page takes `ui.icon`.

**New in 0.14.0:** `sync` and `public` webhooks, instance pages, `profile`, `like`, the `Caller` of a
function, `ui.query`, `ui.download` and `ui.open`. Set `compat.deploMin` to a Deplo release that has what
you use: an older one refuses the new manifest fields, but not the rest, which fails only when it runs
(no `caller`, `BAD_INPUT` for `like`, a click on a download that does nothing).

## `deplo-ext`

| Command | What it does |
| --- | --- |
| `init <slug>` | Creates a minimal extension in `./<slug>`. `--no-ui` or `--no-worker` leaves one part out. |
| `build` | Bundles `src/worker.ts` to `worker/` (ES2020) and `src/ui.ts` to `dist/` with Rolldown, an optional peer dependency: `bun add -d rolldown` (`init` adds it). `src/style.css` may `@import` other style sheets: see [Pages](#pages-ui). |
| `dev` | Serves the pages at `localhost:4400` (`--port`) in the frame Deplo uses, over a stand-in for Deplo, with a button for each function, schedule, event and webhook. |
| `pack` | Writes `checksums.sha256` and `<slug>-<version>.depx`, then checks it. |
| `check [file.depx]` | Runs the install checks on a package (default: the one `pack` would write). `--deplo <version>` checks `compat`, `--public-key <pem>` verifies the signature. |
| `sign <file.depx> --key-file <pem>` | Signs a package in place with the Ed25519 private key in that file, never one on the command line. |

### Trying an extension: `dev` and `/test`

`deplo-ext dev` builds the project, and builds it again when a source changed and you reload. What
Deplo would answer goes in `dev.json`, beside the manifest and never packed:

```json
{
  "settings": { "slackWebhook": "https://hooks.slack.com/services/..." },
  "answers": { "apps.list": [{ "id": "prj_1", "teamId": "team_1", "name": "shop", "status": "running" }] }
}
```

A test does the same with `FakeHost`, whose `answers` may also be functions of the input:

```ts
import { FakeHost } from "@deplocloud/sdk/test";
import * as worker from "./src/worker.ts";

const host = new FakeHost({ manifest, worker, db, answers: { "apps.list": () => apps } });
await host.call("uptime.add_check", { appId: "prj_1" }); // a click; a third argument says whose, { userId, name, permissions }
await host.schedule("check"); // or host.event(name, ids), host.webhook(id, request)
await host.webhook("orders", { body }); // the checked answer of a webhook with "sync"
host.calls; // every call of the last run; also host.toasts, host.drawn (what each slot shows), host.storage
```

Both check permissions, inputs and the 100 calls of a run as Deplo does, and keep the storage in
memory. Neither is the sandbox: the worker runs in Node, so its time and memory limits do not apply.
A function guarded by one of the extension's own permissions is `FORBIDDEN` to a person without it;
one guarded by a Deplo capability always runs, because nobody's role is checked. Not checked either:
whom `email.send` writes to, and `allowPrivate` of `destinations.approve`.

## Functions: `actions`

Each function of the extension has one permission: a user permission it declares in
`user_permissions`, or a Deplo capability such as `view`. A function guarded by a user permission
with `reach: "resource"` can also say which input field names the resource it acts on, so a role
limited to some folders or projects can use it on the resources it reaches:

```json
"actions": {
  "debug.inspect_app": { "permission": "ext.debug.inspect_app", "resource": { "app": "appId" } },
  "debug.report": "ext.debug.read_report",
  "debug.ping": "view"
}
```

- **A page needs at least one function.** Deplo shows an extension's pages to whoever may use one of
  its functions: with no `actions`, nobody sees them.
- `resource` names exactly one kind, `app`, `database` or `project`, and the input field that
  holds its id, a plain identifier (`^[A-Za-z][A-Za-z0-9_]*$`). It is optional.
- Only a user permission with `reach: "resource"` takes a `resource`; a Deplo capability keeps the
  plain string form.
- `readAction(entry)` reads either form as `{ permission, resource?: { kind, field } }`.

The worker's `functions[name]` gets the page's input and, second, a `Caller`: the person who clicked,
`{ userId, name, permissions }`, where `permissions` are those of this extension (`ext.<slug>.*`) that
they hold. An instance admin holds every one of reach `instance`, given or not. Deplo has already
checked the function's own permission.

```ts
export const functions = {
  "debug.report": (input: { full?: boolean }, caller: Caller) => report(caller.userId),
};
```

## Events, webhooks and slots

**Events.** `"events.subscribe: deployment.failed"` in `permissions` runs `events["deployment.failed"]`
of the worker. `EVENTS` lists the names. The payload (`EventPayload`) holds only ids:
`{ event, at, teamId, appId, serverId }`; read the rest with the actions you declare. The events in
`SENSITIVE_EVENTS` are marked at install. `app.state_changed` and `team.state_changed` say that
an App or a team was suspended, reactivated, set to close, deleted or moved, whoever did it, your
extension included: read how it stands now, since a deleted one is no longer there to read.

**Webhooks.** Each entry of `webhooks` gets an address with a secret in it, which the admin copies
from the extension's card; a request to it runs `webhooks[id]` with a `WebhookRequest`
(`{ method, headers, query, body }`). Check the sender's own signature in the worker.

```json
"webhooks": [{ "id": "github", "label": "Pushes from GitHub" }]
```

With `"sync": true` the caller waits for what the handler returns, a `WebhookAnswer`
(`{ status, headers?, body? }`, checked by `webhookAnswer`):

- `status` is 200 to 599 and `body` is text. With 204, 205 and 304 leave `body` out.
- The whole answer as JSON is at most 1,048,576 characters. Escapes count: a JSON `body` takes more
  room than its own length.
- `headers`, at most 20, may name only `content-type`, `cache-control`, `retry-after`,
  `www-authenticate`, `etag` and `x-*`, never `x-deplo-*`, `x-middleware-*`, `x-accel-*` or
  `x-sendfile*`.

Deplo itself answers the caller with:

| Status | When |
| --- | --- |
| `502` | The handler failed, or its answer breaks the rules above. |
| `504` | The wait is over, the queue included. **The run goes on**, so the work may still be done: a caller that repeats must be safe to repeat. |
| `503` | The extension is paused. It has `Retry-After`. |
| `429` | Too many requests. It has `Retry-After`. |

**Slots.** A slot draws in one of Deplo's own pages. Each needs both its `slots` entry and its
`"ui.slot: <slot>"` permission. Deplo draws them all itself, within what fits there:

| Slot | Where | What it holds |
| --- | --- | --- |
| `app.badge` | Beside the app's name, on its page and in the Overview | badge of 20 characters |
| `app.sidebar` | A row on the app's page | badge of 40, 5 actions |
| `app.page` | An entry of the app's menu | its `page`, required |
| `app.settings` | An entry of the app's settings | its `page`, required |
| `app.monitoring` | A card on the app's Monitoring | badge of 20, a line of 120 points |
| `app.domains` | A button above the app's domains | 1 action |
| `app.variables` | The menu that adds a variable | 2 actions |
| `app.logs` | A button above the app's logs | 1 action |
| `domain.badge` | Beside a domain | badge of 20 |
| `deployment.badge` | Beside a deployment, in the lists | badge of 12 |
| `deployment.details` | A deployment's page | badge of 20, 4 rows, 1 action |
| `database.details` | A database's page | badge of 20, 5 rows, 2 actions |
| `server.line` | A server's card | badge of 36 |
| `overview.add` | The Overview's "Add" menu | 2 actions |
| `notifications.add` | The channels a team can add | 1 action |
| `search` | The panel's search, where the extension's pages already are | 5 actions |

Titles take 24 characters and labels 32, except in `app.sidebar`. Where several extensions draw in
one place, Deplo shows the first few and keeps the others one click away.

```json
"slots": {
  "app.sidebar": {
    "title": "Uptime",
    "page": "/",
    "actions": [
      { "label": "Check this app", "function": "uptime.add_check", "sensitive": false },
      { "label": "Outages", "page": "/", "modal": true }
    ]
  }
}
```

A function receives the id the slot is about (`{ appId }`, `{ appId, deploymentId }`,
`{ databaseId }`, or `{}` for the last three slots), and a `sensitive` one asks for a confirmation
first. The page finds it in `ui.appId`, `ui.deploymentId` or `ui.databaseId`. Opening one of Deplo's
pages never runs the worker: the worker sets the badge, the rows and the points ahead, with `ui.slot`.

## Calls that act on no resource

| Call | Input | Resolves to |
| --- | --- | --- |
| `settings.read` | `{ name }`, one of the manifest's `settings` | its value, or `null` while unset. No permission needed. |
| `net.fetch` | `{ url, method?, headers?, body?, timeoutMs? }`, HTTPS and text only | `{ status, headers, body, truncated }`. A redirect is not followed: it is the answer. |
| `ui.toast` | `{ message, kind? }` | `null`. Only during a click: with no person it is `BAD_INPUT`. At most 5 in a run. |
| `ui.slot` | `{ slot, <id>, badge: { label, tone? } \| null, rows?: [{ label, value, tone? }], points?: [{ at, value }] }`, where `<id>` is the `appId`, `deploymentId`, `domainId`, `databaseId` or `serverId` of the slot | `null`. Each call replaces all the slot shows there. |

- `net.fetch` reaches the hosts declared with `net.fetch: <host>`, on the standard port, and the exact
  origin of the `url` setting named by `net.fetch.configurable: <setting>`. An extension of a
  [profile](#the-hosting-profile) also reaches the origins approved for `net.fetch.approved`. Sent bodies are at most
  256 KB, answers 1 MB, and the wait 8 s or your `timeoutMs` (`FETCH_LIMITS`).
- A toast's `message` or a badge's `label` that is a key of `locales/` is shown in each person's
  language.

## Pages: `/ui`

A page runs in a sandboxed iframe and talks to Deplo's Shell over a `MessageChannel`; it never
sees a token. `defineUI()` connects and resolves once the Shell has sent the language, the theme
and the package's `locales/<lang>.json`:

```ts
import { DeploError, defineUI } from "@deplocloud/sdk/ui";

const ui = await defineUI();
document.title = ui.t("pages./.title");
try {
  const report = await ui.call("debug.report", {}); // one of this extension's functions
} catch (e) {
  if (e instanceof DeploError) console.log(e.code); // NOT_FOUND, FORBIDDEN, BAD_INPUT, CONFLICT, RATE_LIMITED, UNAVAILABLE, INTERNAL, TIMEOUT
}
ui.onTheme((theme) => console.log(theme.mode));
```

| Member | What it is |
| --- | --- |
| `lang`, `brand` | The user's language, already set on `<html>`; the instance's `name` and optional `logoUrl`. |
| `theme` | `{ mode, vars }`, already applied: the CSS variables of Deplo's theme (`--background`, `--foreground`, `--primary`, `--border`, `--radius`, all in `THEME_VARIABLES`) on `<html>`, plus a `dark` class in dark mode. |
| `t(key, vars?)` | The message for `key`, `{name}` filled from `vars`; the key itself when it is missing. |
| `appId` | The app whose page opened this one through a slot, if one did. |
| `query` | The query of the panel's address, as strings: `?customer=u_1` is `{ customer: "u_1" }`. Empty when there is none. |
| `navigate(path)` | Shows another page of the extension, one of `ui.pages`. |
| `call(fn, input?)` | Runs a function of this extension as the user; rejects with a `DeploError` and its `code`. |
| `download({ name, type, text })` | Saves a file on the person's computer: `text/plain`, `application/json` or `text/csv`, at most 5 MB, with a name that ends in `.txt`, `.json` or `.csv` to match. |
| `open(path)` | Leaves for a page of the panel, such as `/settings`: one leading `/`, no `//` even in the query (encode it), nothing under `/api`. |
| `onTheme(listener)` | Called after each theme change; returns the unsubscribe. |

`download` and `open` work only right after a click or a key: a page that prepares a file for long
offers a button once it is ready. They throw a `DeploError` when refused, and Deplo checks both again.

**Fonts and dropdowns are Deplo's by default.** Deplo puts its own style sheet under yours: its font
on the text and the controls, its mono on `code`, `kbd`, `pre` and `samp` (also as `--font-sans` and
`--font-mono`), and its look on `<select>`. Whatever `ui.styles` sets wins. After `defineUI()` a plain
`<select>` also opens Deplo's own dropdown, drawn by the panel over the page: `value`, `input`,
`change`, `<optgroup>`, `disabled` and `hidden` work as usual. A `multiple` one, one with a `size` or
one with more than 1000 options keeps the browser's list, and so does one whose `mousedown` and
`keydown` you `preventDefault()`.
`deplo-ext dev` shows the browser's fonts and lists.

**Split your styles into files.** Deplo links one style sheet, the one in `ui.styles`. Write as many as
you like: `build` starts from `src/style.css` and puts each file in place of the `@import` that names it.

```css
@import "./styles/base.css";
@import "./styles/pages.css";
```

A path starts from the file that writes it. Only a file of the extension works, without a media query
or a layer: anything else stops the build. A `url()` is left as it is, so it always starts from `ui.styles`.

The frame allows scripts only: a `<form>` cannot submit, so handle the button's click, and the page
reaches no network of its own.

The protocol (`PROTOCOL_VERSION`, `ConnectMessage`, `InitMessage`, `CallMessage`, `ResultMessage`,
`ThemeMessage`, `DropdownMessage`) is exported from the same entry, so Deplo's Shell and the page stay in step.

`locales/<lang>.json`, one per Deplo language (`en`, `it`, `es`, `de`, `fr`, `pt-BR`), is a flat
object of strings, at most 512 KB. Its keys translate the manifest (`name`, `description`,
`permissions.<user permission>`, `pages.<path>.title`, `settings.<id>.label`,
`webhooks.<id>.label`, `slots.<slot>.title`, `slots.<slot>.<function or page>`) or are free `ui.*`
texts for the page; `check` refuses any other key, and a key naming nothing in the manifest.

`static/` holds only PNG, WebP, JPEG, SVG, WOFF2 and JSON files, at most 512 KB each, and `check`
refuses a file whose content is not the type its name says, or an SVG with a `<script>`, an `on*`
handler, a `<foreignObject>` or a link (`href`, `url()`, `@import`) that leaves the file.

The JavaScript in `dist/` and `worker/` (`.js`, `.mjs`, `.cjs`) may not use the global `eval` or
`new Function`, or import a module from another host (`import`, `export ... from` or `import()`
with an `http:`, `https:` or `//` address); `check` refuses the package. A member named `eval`
(`obj.eval`, `{ eval: ... }`, `{ eval() {} }`) passes. It is a filter, not the
sandbox.

## Storage: `db/schema.json`

Every extension gets its own Postgres schema with a key-value table, `kv`, and the tables it
declares in `db/schema.json`:

```json
{
  "tables": {
    "probes": {
      "columns": {
        "id": { "type": "text" },
        "attempts": { "type": "integer", "default": 0 },
        "created_at": { "type": "timestamptz", "default": "now" },
        "note": { "type": "text", "nullable": true }
      },
      "primaryKey": ["id"],
      "indexes": [["created_at"]]
    }
  }
}
```

- Column types: `text`, `integer`, `bigint`, `boolean`, `real`, `timestamptz`. No JSON columns.
  A `default` is a literal of the column type, or `"now"` for `timestamptz`.
  A `bigint` is read back as a JSON number, rounded beyond 2^53: keep a longer id in a `text` column.
- Names match `^[a-z][a-z0-9_]{0,62}$`; `kv` and Postgres system columns are reserved. At most
  32 tables, 64 columns and 8 indexes a table (`DB_LIMITS`).
- `check` refuses a broken `db/schema.json`. An update may only add: new tables, new nullable or
  defaulted columns, new indexes, or make a column nullable. `diffDbSchema(old, next)` lists what it
  adds and relaxes and, by name, everything it would drop, rename or change.

A worker reaches storage through `__deplo.call`:

| Call | Input | Permission |
| --- | --- | --- |
| `storage.read` | `{ key }` | `storage.read` |
| `storage.write` | `{ key, value }`, any JSON value | `storage.write` |
| `storage.select` | `{ table, columns?, where?, orderBy?, limit?, offset? }` | `storage.read` |
| `storage.insert` | `{ table, rows }` | `storage.write` |
| `storage.update` | `{ table, where, set }` | `storage.write` |
| `storage.delete` | `{ table, where }` | `storage.write` |

`where` is `{ column: value }` for equality (`null` for IS NULL) or
`{ column: { eq, ne, lt, lte, gt, gte, like } }`; every condition must hold, and `update` and `delete`
need at least one. `like` is for `text` columns and ignores case: `%` is any text, `_` one character,
and `\` before either makes it literal.

One answer of `storage.select` holds at most 8 MB, and one run reads at most 64 MB
(`STORAGE_LIMITS`): past either the call is `BAD_INPUT`.

## Writes

`writeInputs` in `@deplocloud/sdk/manifest` holds the input schema of every write Deplo runs; each
mirrors Deplo's MCP tool for the same operation. `WriteInput<A>` and `WriteOutputs[A]` type a call.
Every write may also name `teamId`; otherwise it lands in the team of the click.

| Action | Input | Resolves to |
| --- | --- | --- |
| `folders.create` | `{ name, parentId?, color? }` | `Folder` |
| `folders.organize` | `{ id, name?, color?, parentId? }`, `null` clears color and parent | `null` |
| `folders.delete` | `{ id }` | `null` |
| `projects.create` | `{ name, color? }` | `Project`, with its environments |
| `projects.organize` | `{ id, name?, color? }` | `null` |
| `projects.delete` | `{ id }` | `null` |
| `environments.manage` | `{ op: "create", projectId, name }` | `Environment` |
| | `{ op: "update", id, name?, makeDefault?, branch? }` | `null` |
| | `{ op: "delete", id }` | `null` |
| `apps.create` | `{ name, source, repoUrl?, repo?, branch?, installationId?, connectionId?, dockerImage?, serverId?, projectId?, environmentId?, folderId?, autoDeploy? }`, `source` is `GIT`, `GITHUB` or `DOCKER_IMAGE` | `App`, not deployed |
| `apps.configure` | `{ appId, name?, build?, resources?, autoDeploy?, framework?, healthCheck?, restartWhenUnresponsive?, replicas?, stickySessions?, rollbackKeep?, buildServerId?, buildFallback? }` | `null` |
| `apps.move` | `{ appId, folderId? \| projectId? \| environmentId? }`, none is the top level | `null` |
| `apps.delete` | `{ appId }` | `null` |
| `apps.deploy`, `apps.redeploy` | `{ appId }` | `{ accepted: true, deploymentId }` |
| `apps.deploy.cancel` | `{ id }` (a deployment) or `{ appId }` (every one in flight) | `null` |
| `apps.rollback` | `{ deploymentId }` | `{ accepted: true, deploymentId }`, the new one |
| `apps.start`, `apps.stop`, `apps.restart` | `{ appId }` | `{ accepted: true }` |
| `domains.write` | `{ op: "add", appId, name, service?, port?, certProvider?, securityHeaders?, corsOrigins?, pathPrefix?, stripPrefix? }` | `Domain` |
| | `{ op: "update", id, name?, service?, port?, certProvider?, securityHeaders?, corsOrigins? }`, `{ op: "verify", id }`, `{ op: "primary", id }` | `null` |
| `domains.delete` | `{ id }` | `null` |
| `apps.env.write` | `{ op: "set", appId, key, value, secret?, note? }`, a secret unless `secret: false` | `EnvVar`, value `null` for a secret |
| | `{ op: "note", id, note? }` | `null` |
| | `{ op: "import", appId, blob }`, `.env` text | `{ added, skippedSecrets }` |
| `apps.env.delete` | `{ id }`, the id of `apps.env.read` | `null` |
| `apps.basic_auth.write` | `{ op: "add", appId, username, password }` | `BasicAuthUser`, never the password |
| | `{ op: "update", id, password }`, `{ op: "remove", id }` | `null` |
| `apps.crons.manage` | `{ op: "create", appId, name, command, schedule, ... }` | `CronJob` |
| | `{ op: "run", id }` | `{ accepted: true, runId }` |
| | `{ op: "update", id, ... }`, `{ op: "delete", id }`, `{ op: "cancel", id }` (a run), `{ op: "switch", appId, enabled }` | `null` |
| `apps.previews.manage` | `{ op: "settings", appId, enabled?, autoDeploy?, ... }`, `{ op: "destroy", id }` | `null` |
| | `{ op: "deploy", appId, prNumber }`, `{ op: "redeploy", id }`, `{ op: "approve", id }` | `{ accepted: true, previewId }` |
| `apps.security.ignore` | `{ op: "ignore", appId, vulnIds, reason?, days? }`, `{ op: "unignore", appId, vulnIds }` | `null` |
| `apps.console` | `{ appId, command, target? }`, `target` a container of the app | `{ output }` |
| `databases.create` | `{ name, type, version, serverId?, dbName?, username? }`, `type` is `postgres`, `mysql`, `mariadb`, `mongodb` or `redis` | `Database`, still provisioning |
| `databases.configure` | `{ databaseId, name?, version?, customImage?, customCommand?, resources?, environmentId? }` | `null` |
| `databases.start`, `databases.stop`, `databases.restart` | `{ databaseId }` | `{ accepted: true }` |
| `databases.delete` | `{ databaseId }`, with its container, volume and backups | `null` |
| `databases.console` | `{ databaseId, command }` | `{ output }` |
| `backups.schedule.write` | `{ op: "create", name, appId? \| databaseId?, destinationId, schedule, retentionCount?, timezone? }` | `Backup` |
| | `{ op: "update", id, name, destinationId, schedule, retentionCount?, timezone? }`, `{ op: "switch", id, enabled }`, `{ op: "delete", id }` | `null` |
| `backups.run` | `{ scheduleId }`, or `{ appId \| databaseId, destinationId }` | `{ accepted: true, runId }` |
| `backups.restore` | `{ runId }`, a database's backup | `{ accepted: true }` |
| `backups.delete` | `{ runId }`, one backup and its artifact | `null` |
| `notifications.manage` | `{ op: "list" }` | `NotificationChannel[]`, never a secret |
| | `{ op: "create", kind, enabled, events, ... }`, `{ op: "update", id, ... }`, `events` named as in `EVENTS` | `NotificationChannel` |
| | `{ op: "test", id }`, `{ op: "delete", id }` | `null` |
| `registries.manage` | `{ op: "list" }` | `Registry[]`, never the password |
| | `{ op: "add", name, type, username, password, registryUrl? }`, `type` is `dockerhub`, `ghcr`, `gitlab` or `generic`; `{ op: "delete", id }` | `null` |
| `monitoring.manage` | `{ op: "read" }`, `{ op: "switch", enabled }` | `{ saveMetrics }` |

A long action resolves as soon as it starts: follow it with `apps.read` or `databases.read`.
`apps.redeploy` rebuilds from scratch (`rebuild_app`). `apps.configure` leaves out what reaches
past `configure_apps`: the console switch, the deploy hook and compose flags.

Group 3 leaves out what needs another capability or resource: a database's crons and security
updates, preview-only variables (`manage_env`), and the domain fields the MCP tools do not offer.
`apps.console` runs one command only when a person turned the app's console on; otherwise Deplo
answers `BAD_INPUT`. A database's connection string and password are never returned.
`databases.configure` leaves out the public port (an admin grant) and the server move.
A secret is write-only: no action returns the value of a secret variable.
`monitoring.manage` acts on the whole panel, not on one team: turning it off drops the history kept
so far.

## The hosting profile

`"profile": "hosting"` is for the Hosting extension, which a hosting Deplo downloads signed: Deplo refuses
a package that declares it from anywhere else. Without it, `check` refuses all of this:

| Field | What it opens |
| --- | --- |
| `permissions` | The instance actions below, which act on users, teams and servers of the whole panel. |
| `"net.fetch.approved"` in `permissions` | `net.fetch` to the origins approved with `destinations.approve`, beyond the 5 declared ones. |
| `webhooks[].public` | An address with no secret in it, and whatever follows it: the request also has `path`, with no leading slash, and `ip`. The worker checks who calls. |
| `storage.quotaMb` | Up to 1024, instead of 100. |

`"area": "instance"` on a page of `ui.pages` needs no profile, but a function guarded by a user
permission with `reach: "instance"`. The page lives outside every team, and a slot cannot open it.

`instanceInputs` holds the input schema of each instance action; `InstanceInput<A>` and
`InstanceOutputs[A]` type a call. A change of a team's or an App's state, and of an address, answers
`accepted` once the state is written: the containers and the ports follow. Read them with
`instance.teams.read`, where `pendingStops` names what has not stopped yet.

| Action | Input | Resolves to |
| --- | --- | --- |
| `users.provision` | `{ email, name, locale }`, a user with no password yet | `{ userId }`; a taken email is `CONFLICT` |
| `users.read` | `{ userId }` or `{ email }` | `InstanceUser` or `null` |
| `users.update` | `{ userId, name?, locale?, email? }`, the email only before activation | `null` |
| `users.activation_link` | `{ userId, send }` | `AccountLink`, or `{ sent: true, expiresAt }` with `send` |
| `users.login_link` | `{ userId, teamId }` or `{ userId, appId }` | `AccountLink`, single use |
| `users.export` | `{ userId, cursor? }` | `UserExport`, a page at a time until its `cursor` is `null` |
| `teams.provision` | `{ name, ownerUserId, preset, deleteWhenEmpty, serverId? }`, `preset` is `one_app` or `managed`; `serverId` is where its first App or database goes while it has room | `{ teamId, slug }` |
| `teams.rename` | `{ teamId, name }` | `null` |
| `teams.suspend` | `{ teamId, reason?, payUrl? }`: again while it lasts, a `payUrl` replaces the link, `null` removes it, none keeps it | `{ accepted: true }` |
| `teams.reactivate` | `{ teamId }` | `{ accepted: true }` |
| `teams.close` | `{ teamId, reason?, graceDays? }` | `{ accepted: true, closesAt }` |
| `teams.cancel_close` | `{ teamId }` | `{ accepted: true }` |
| `teams.ceiling` | `{ teamId, preset }`, `null` lifts it | `null` |
| `teams.quota` | `{ teamId, quota }`, the whole quota: a field left out is not sold, `null` removes it; the ranges are Deplo's | `TeamQuota` or `null` |
| `teams.smtp` | `{ teamId, open }` | `{ notApplied }`, names of servers that did not take it now: they do at their next link or the team's next deploy there |
| `apps.provision_template` | `{ teamId, templateSlug, variantSlug?, name?, serverId?, inputs? }`, `name` at most 60 characters | `App`, not deployed |
| `apps.suspend`, `apps.reactivate`, `apps.close`, `apps.cancel_close` | As the team's, with `appId` | As the team's |
| `apps.move_server` | `{ appId, serverId }` | `{ accepted: true }` |
| `ip.pool.read` | `{ serverId }` | `PoolAddress[]` |
| `ip.pool.set` | `{ serverId, address, kind }`, `kind` is `shared`, `dedicated` or `null` for out of the pool | `null` |
| `ip.subnets.read` | `{ serverId }` | `IpSubnet[]` |
| `ip.subnets.set` | `{ serverId, cidr, use, teamId? }`, `use` is `shared`, `dedicated` (one address at a time) or `team` (all of it for one team) | `null` |
| `ip.subnets.remove` | `{ serverId, cidr }` | `null` |
| `ip.assign` | `{ serverId, address, teamId, appId?, billingClientRef? }` | `{ accepted: true, assignmentId }` |
| `ip.release` | `{ assignmentId }` | `{ accepted: true }` |
| `ip.history` | `{ serverId?, address? }`, at least one | `IpAssignment[]`, newest first, the last 200 only |
| `instance.teams.read` | `{ teamId?, limit?, offset? }` | `InstanceTeam[]`, with its `ownerUserId`; also `apps` when `teamId` is given, each with its `serverId` and `status` |
| `servers.capacity` | `{}` | `ServerCapacity[]`, with `online` |
| `usage.read` | `{ teamId, appId?, month? }`, `current` or `previous` | `TeamUsage`, with `backupBytes`; also `app` when `appId` is given: its CPU, memory, disk and traffic, each `null` while not measured |
| `templates.read` | `{ templateSlug? }` | `InstanceTemplate[]`, whose variants say `publishesPorts` |
| `abuse.search` | `{ ip, at, windowMinutes, port?, host? }`, `windowMinutes` at most 1440 | `AbuseResult` |
| `email.send` | `{ to, subject, text }`, to a user of this Deplo or the person who clicked | `null` |
| `destinations.approve` | `{ op: "approve", origin, allowPrivate? }` (a click only), `{ op: "remove", origin }`, `{ op: "list" }` | `ApprovedDestination[]` |
| `hosting.settings.write` | `{ op: "read" }`, `{ op: "write", graceDays?, connectionLogDays?, accessLogDays?, cpuOvercommit? }` | `HostingSettings`: the four values, `panelUrl`, and whether brand, apps' domain and email are set (`brandSet`, `appsZoneSet`, `emailSet`); `notApplied` names the servers that did not take the new log days yet |
| `servers.accept` | `{ serverId, accepted }` | `null` |

In `FakeHost` and `dev.json`, the approved origins are those `answers["destinations.approve"]` gives.

## Examples

`examples/uptime` is a whole extension to start from: it checks every minute that apps are up, alerts
on Slack, shows a badge on each app and has a page, six languages and tests (`test/uptime.test.ts`).
Try it with `deplo-ext dev`.

`examples/debug` declares the whole catalog and calls every action from its worker, with a page
that shows the report. `examples/debug/debug-0.9.0.depx` is it packed.

## Development

```sh
bun install
bun run lint && bun run typecheck && bun run test
```

Releases are published by CI: a merged PR that bumps `version` in `package.json` triggers
`release.yml`, which publishes to npm through trusted publishing.

## License

MIT
