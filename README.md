# @deplocloud/sdk

Build and check extensions for [Deplo](https://deplo.build): the manifest schema, the `.depx`
install checks, and the `deplo-ext` command that turns a project into a package.

> **0.x, preview.** Deplo cannot run extensions yet and the contract can still change between minor
> versions. The worker API comes in a later release.

## Install

```sh
bun add -d @deplocloud/sdk rolldown   # rolldown only if you run deplo-ext build
```

`rolldown` is an optional peer dependency: `/manifest`, `/package`, `/ui`, `pack` and `check` work
without it, so a server that only checks packages never installs its native binary.

## Entry points

| Entry | What it gives you |
| --- | --- |
| `@deplocloud/sdk/manifest` | The strict `manifest.json` schema (`parseManifest`, `readAction`), the permission catalog names and `NEVER_GRANTED`; the `db/schema.json` schema (`parseDbSchema`, `diffDbSchema`) and the storage call inputs (`storageInputs`, `STORAGE_CALLS`). |
| `@deplocloud/sdk/package` | `checkPackage(bytes, options)`: the install checks Deplo runs on a `.depx`, in order, first failure stops. |
| `@deplocloud/sdk/ui` | `defineUI()` for an extension page, and the Shell protocol types Deplo builds against. Browser only. |
| `deplo-ext` (bin) | The command below. |

## `deplo-ext`

| Command | What it does |
| --- | --- |
| `init <slug>` | Creates a minimal extension in `./<slug>`. `--no-ui` or `--no-worker` leaves one part out. |
| `build` | Bundles `src/worker.ts` to `worker/` (ES2020) and `src/ui.ts` to `dist/` with Rolldown, an optional peer dependency: `bun add -d rolldown` (`init` adds it). |
| `pack` | Writes `checksums.sha256` and `<slug>-<version>.depx`, then checks it. |
| `check [file.depx]` | Runs the install checks on a package (default: the one `pack` would write). `--deplo <version>` checks `compat`, `--public-key <pem>` verifies the signature. |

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

- `resource` names exactly one kind, `app`, `database` or `project`, and the input field that
  holds its id, a plain identifier (`^[A-Za-z][A-Za-z0-9_]*$`). It is optional.
- Only a user permission with `reach: "resource"` takes a `resource`; a Deplo capability keeps the
  plain string form.
- `readAction(entry)` reads either form as `{ permission, resource?: { kind, field } }`.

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
| `lang`, `brand` | The user's language; the instance's `name` and optional `logoUrl`. |
| `theme` | `{ mode, vars }`, already applied: the CSS variables of Deplo's theme (`--background`, `--foreground`, `--primary`, `--border`, `--radius`, all in `THEME_VARIABLES`) on `<html>`, plus a `dark` class in dark mode. |
| `t(key, vars?)` | The message for `key`, `{name}` filled from `vars`; the key itself when it is missing. |
| `call(fn, input?)` | Runs a function of this extension as the user; rejects with a `DeploError` and its `code`. |
| `onTheme(listener)` | Called after each theme change; returns the unsubscribe. |

The protocol (`PROTOCOL_VERSION`, `ConnectMessage`, `InitMessage`, `CallMessage`, `ResultMessage`,
`ThemeMessage`) is exported from the same entry, so Deplo's Shell and the page stay in step.

`locales/<lang>.json`, one per Deplo language (`en`, `it`, `es`, `de`, `fr`, `pt-BR`), is a flat
object of strings, at most 512 KB. Its keys translate the manifest (`name`, `description`,
`permissions.<user permission>`, `pages.<path>.title`, `settings.<id>.label`) or are free `ui.*`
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
`{ column: { eq, ne, lt, lte, gt, gte } }`; every condition must hold, and `update` and `delete`
need at least one.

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
| `backups.delete` | `{ runId }`, one backup and its artifact | `null` |

A long action resolves as soon as it starts: follow it with `apps.read` or `databases.read`.
`apps.redeploy` rebuilds from scratch (`rebuild_app`). `apps.configure` leaves out what reaches
past `configure_apps`: the console switch, the deploy hook and compose flags.

Group 3 leaves out what needs another capability or resource: a database's crons and security
updates, preview-only variables (`manage_env`), and the domain fields the MCP tools do not offer.
`apps.console` runs one command only when a person turned the app's console on; otherwise Deplo
answers `BAD_INPUT`. A database's connection string and password are never returned.
`databases.configure` leaves out the public port (an admin grant) and the server move.
`secrets.reveal`, `monitoring.manage`, `backups.run` and `backups.restore` are not typed yet:
Deplo answers `UNAVAILABLE`.

## Example

`examples/debug` declares the whole catalog and calls every action from its worker, with a page
that shows the report. `examples/debug/debug-<version>.depx` is the packed result.

## Development

```sh
bun install
bun run lint && bun run typecheck && bun run test
```

Releases are published by CI: a merged PR that bumps `version` in `package.json` triggers
`release.yml`, which publishes to npm through trusted publishing.

## License

MIT
