# @deplocloud/sdk

Build extensions for [Deplo](https://deplo.build): pages that live inside the panel, a worker that runs
on schedules and events, and the `deplo-ext` command that turns them into a `.depx` package.

> **0.x, preview.** The `v1` contract is still being fixed and Deplo cannot run extensions yet.
> Expect breaking changes between minor versions until `1.0`.

## Quick start

```sh
npx @deplocloud/sdk init my-extension   # or: bunx @deplocloud/sdk init my-extension
cd my-extension
npm install
npx deplo-ext build                     # writes my-extension-0.1.0.depx
```

`init` creates a worker and a page. Use `--no-ui` or `--no-worker` to leave one out.

## Project layout

```text
manifest.json         identity, permissions, functions, routes, pages, settings, schedules
src/worker.ts         the worker, bundled to worker/index.mjs
src/ui.ts             the page, bundled to dist/index.mjs
src/style.css         copied to dist/style.css when the manifest declares ui.styles
static/               icons, images, fonts (png, webp, jpg, svg, woff2, json)
locales/<lang>.json   the manifest's strings and { "messages": { ... } }; English is the source
db/schema.json        the extension's own tables; Deplo runs the DDL
```

## The worker

```ts
import { defineWorker, deplo, route } from "@deplocloud/sdk";
import * as z from "zod";

const notes = deplo.db.table<{ id: string; text: string }>("notes");

export default defineWorker({
  functions: {
    "notes.list": () => notes.select({ orderBy: [["id", "desc"]], limit: 50 }),
  },
  routes: {
    "POST /v1/notes": route(
      {
        summary: "Add a note",
        body: z.object({ text: z.string().max(500) }),
        responses: { 201: z.object({ id: z.string() }) },
      },
      async (ctx, input) => {
        const { body } = input();
        const id = await deplo.crypto.random(8);
        await notes.insert({ id, text: body.text });
        return { status: 201, body: { id } };
      },
    ),
  },
  onSchedule: {
    async check() {
      for (const app of await deplo.apps.list()) {
        if (app.status === "error") await deplo.apps.restart({ appId: app.id });
      }
    },
  },
});
```

- **Handlers:** `functions` (one per key of `actions`; the only thing a page can call), `routes`
  (one per `routes[]`, keyed `"METHOD /path"`), `continuations`, `onSchedule` (one per
  `schedules[].id`) and `onEvent`. Only a function carries a person (`user`, `teamId`, `locale`);
  a cron, an event or a request never does.
- **Runtime:** QuickJS compiled to WebAssembly: no Node, no network, no `crypto`, no `Intl`, no
  timers, no `TextEncoder`. `URL` and `URLSearchParams` are there (no IDNA, no IPv4 shorthand).
  `deplo-ext build` bundles everything and lowers it to **ES2020**. What the runtime lacks is a host
  call: `deplo.crypto.random|sha256|hmacSha256`, `deplo.fetch`, `deplo.messages(locale)`,
  `deplo.instance()` (URL, brand name, default language) and `deplo.settings()`.
- **Limits:** `worker.timeoutMs` (at most 10 s) counts only the worker's own code. Each call to Deplo
  has its own 10 s (`ACTION_TIMEOUT_MS`), and a whole invocation ends at 60 s (`MAX_INVOCATION_MS`);
  past either, `TIMEOUT`. Anything longer is a job and `waitFor`.
- **Storage:** `deplo.db.table(name)` with `select`, `first`, `count`, `insert`, `update`, `delete`
  (`where` takes values, `null`, `ne`, `in`, `gt`/`gte`/`lt`/`lte`, `contains` and `or`) and `deplo.db.batch`
  for all or nothing. Tables live in `ext_<slug>`; a `secret` column is sealed by Deplo.
- **Inbound HTTP:** a route answers under `/api/ext/<slug><path>`. `auth.bearer: "table.column"`
  makes Deplo check `sha256(bearer)` against that column and hand the row id as `ctx.auth`; the
  worker never sees the key. Before the worker wakes, Deplo answers `429` with `Retry-After` past
  600 requests a minute per key (per address on an open route) and `400` past a 256 KiB body. A
  long job answers with `waitFor(jobId, { timeoutMs, continuation })`: Deplo holds the request (at
  most 15 minutes) and calls the continuation when the job settles.
- **API document:** `route(spec, handler)` declares a route's `summary`, `body`, `query` and
  `responses` as zod schemas. `input()` checks body and query against them (`BAD_INPUT` otherwise),
  when the handler asks: its own guards run first. `deplo-ext build` writes `openapi.json` into the
  package from the manifest's routes and these specs, and Deplo serves it at
  `/api/ext/<slug>/openapi.json`.
- **Outbound HTTP:** `net.fetch:<host>` for a fixed host, `net.fetch.configurable:<setting>` for a
  URL setting, and `net.fetch.approved:<purpose>` for an address a person approves in a native
  dialog (`ui.requestDestination`).
- **Text:** `translator(messages)` and `format(text, params)` speak ICU plurals
  (`{n, plural, one {# app} other {# apps}}`), for emails and anything the worker writes.
- **Calls:** every action goes through `globalThis.__deplo.call`, which the Extension Host provides.
  Deplo checks each call against the manifest and the person's permissions: the SDK only adds types.

## The page

```ts
import { defineUI } from "@deplocloud/sdk/ui";

defineUI({
  async mount(root, ui) {
    const notes = await ui.fn<{ text: string }[]>("notes.list");
    root.textContent = ui.t("notes.count", { n: notes.length });
  },
});
```

- **Pages call functions only** (`ui.fn`), never Deplo's actions: the function is where the
  extension checks its input, and the manifest maps each one to the permission it needs.
- **The frame:** a sandboxed iframe (`FRAME_SANDBOX`: scripts and forms) under `frameCsp(assets)`,
  which allows the extension's own files and nothing else; `form-action 'none'` lets a form fire
  `submit` without sending anything anywhere, and its `sandbox` directive keeps a file opened in its
  own tab sandboxed too. The Shell holds the session; the page never sees it.
- **What the Shell does for the page** (protocol v2): native `confirm`, `copy`, `download`,
  `openExternal`, `toast`, `navigate` and `onRoute` (the path is the panel's URL; `{ panel: true }`
  leaves for a page of the panel itself), `resize` (the frame
  is as tall as its content), `requestDestination`, and `can(permission)`, which is cosmetic:
  Deplo decides every call.
- **What it hands over:** `locale` and `t` (messages already merged over English), `brand` (the
  white-label name and logo), `user`, `area` and `teamId`. The theme arrives as CSS variables with
  Deplo's own names (`--background`, `--foreground`, `--primary`, `--border`, `--radius` and the
  rest) and follows light and dark on its own.

## The v1 actions

| Action | Input | Output |
| --- | --- | --- |
| `apps.list` | `limit?` (default 50, max 200), `offset?` | `App[]` |
| `apps.read` | `appId` | `App & { latestDeployment }` |
| `apps.restart` | `appId` | `{ accepted: true }` as soon as the restart starts |
| `logs.read` | `appId`, `lines?` (1-500, default 200), `container?` | `{ container, lines, truncated }` |
| `templates.list` | | `Template[]`, the catalog the New App funnel shows |

- `App.status` is one of `running`, `stopped`, `deploying`, `busy`, `error`.
- **Instance actions** (`users.*`, `teams.*`, `apps.provision_template`, `apps.limits.write`,
  `services.*`, `placement.pick`, `ip.*`, `servers.capacity.read`, `usage.read`, `abuse.lookup`,
  `email.send`, `jobs.read`, `setup.read`) are typed too, and only an extension with a `profile`
  may hold them: a DeploCloud extension the instance profile preinstalls.
- **The core's own rules on them:** `users.update`, `users.export`, `users.*_link` and
  `teams.rename` refuse a staff account and a user or team the extension never provisioned.
  `services.move` swaps each address for one of its kind on the new server and answers `CONFLICT`
  up front when that server has no room or too few free addresses. `ip.assign` and `services.move`
  give each App's new `url`: a dedicated address answers on a name of its own, since a generated
  domain names the server's address. `setup.read` lists the panel's
  own first-run steps (`branding`, `appDomain`, `email`, `backups`), each with the page that
  settles it and, when one is stuck, the `problem`.
- Every other action of the catalog is callable with `deplo.call(name, input)`.
- Errors are `DeploError` with a stable `code`: `NOT_FOUND`, `FORBIDDEN`, `BAD_INPUT`, `CONFLICT`,
  `RATE_LIMITED`, `SERVER_UNREACHABLE`, `SERVER_OUTDATED`, `UNAVAILABLE`, `TIMEOUT`, `INTERNAL`;
  `HTTP_STATUS` maps each to its status. Deplo's `TWO_FACTOR_REQUIRED` and `GITHUB_LIMITED` never
  reach an extension.

## Testing

`@deplocloud/sdk/testing` is a stand-in Extension Host: the same contract, no QuickJS.

```ts
import { createTestHost } from "@deplocloud/sdk/testing";
import worker from "../src/worker";

const host = createTestHost({ manifest, db, actions: { "apps.list": () => [] } });
await host.run(worker, "notes.list", {}, { user: { id: "usr_1", name: "Ada" } });
const res = await host.request(worker, "GET", "/v1/ping", { bearer: "key_123" });
```

`run`, `request` (route, bearer, the long wait, errors as JSON) and `schedule` drive the worker;
`calls`, `fetches` and `tables` show what it did; `approve(purpose, url)` stands in for the native
dialog. An action without a stub answers `UNAVAILABLE`. The limits above apply; `limits` shortens
them for a test. A route with a spec must answer what the spec says: any other status or body is a
`500`, so the published `openapi.json` cannot drift from the code.

## `deplo-ext`

| Command | What it does |
| --- | --- |
| `init <slug>` | Creates a project. `--no-ui`, `--no-worker`. |
| `check [file.depx]` | Runs Deplo's install checks, signature excluded. Without a file it builds in memory and checks that. |
| `build` | Bundles, writes `checksums.sha256` and the `.depx`, then checks it. |
| `dev` | Runs the project on a local Extension Host at `http://localhost:4400` (Bun), signed in as an owner; an edit rebuilds it. |
| `keygen <name>` | Writes `<name>.key` (keep it offline) and prints the public key Deplo trusts. |
| `sign <file.depx> <name>.key` | Signs a package in place. |
| `serve` | Runs extensions beside a real Deplo (Bun): below. |

The checks run in Deplo's order and stop at the first failure: sizes, paths, checksums, manifest,
`static/` files, static analysis (`eval`, `new Function`, remote imports). Slot and event names must
be in the `v1` catalogs (`SLOTS`, `EVENTS`), and the worker answers each one. `db/schema.json` and every
`locales/<lang>.json` are checked too: a message English lacks, or a `{placeholder}` English does
not use, fails; a message a language lacks falls back to English.

`dev` answers `apps.list`, `apps.read`, `apps.restart` and `logs.read` with two sample apps; a
`dev.json` beside the manifest adds or replaces answers (`{ "actions": { "<action>": <answer> } }`)
and fills the settings (`{ "settings": { "<key>": "<value>" } }`). Every other action is `UNAVAILABLE`.

## `deplo-ext serve`

The Extension Host and its Shell beside a Deplo that does not have them yet: pages, slots, crons,
`/api/ext/<slug>/*` and the instance actions, through Deplo's own API. What Deplo cannot do yet
(quotas, service states, the address pool, activation links, the outbox) is kept in Postgres.
Team actions (`apps.*`, `logs.read`) are not emulated: Deplo's own Esecutore runs them, so serve
answers them `UNAVAILABLE`.

| Variable | What it is |
| --- | --- |
| `DEPLO_URL`, `DEPLO_TOKEN` | The panel, and an instance admin's API token with every permission |
| `EXT_DATABASE_URL` | Postgres for installs, extension tables and the engine's records |
| `EXT_SECRET` | 16 characters or more: seals secret settings and signs page tokens |
| `EXT_PUBLIC_URL` | Where people open the Shell; a hostname, since a CSP cannot name an IPv6 address |
| `EXT_BRAND`, `EXT_BRAND_LOGO` | The instance's name and logo |
| `EXT_PROFILE`, `EXT_PACKAGES`, `EXT_TRUSTED_KEYS` | A profile, the folder of its signed `.depx`, the keys that sign them |
| `EXT_DENIED_CIDRS`, `EXT_PRIVATE_OK` | Networks no extension reaches; private addresses one may |
| `EXT_EXTRA_ADDRESSES` | Addresses a server has beyond its own, by server name (`{"srv-1": ["203.0.113.60"]}`); a free one listed under another server moves there |
| `PORT`, `HOST` | Where it listens: `4300` on every address by default |

People sign in with their Deplo email and password (two-factor accounts with an API token); the
password goes to Deplo once and is never kept. Sessions live in Postgres, so a restart keeps them,
and `users.sso_link` opens this Shell, once, within a minute.

Once a minute it also reads Deplo for what Deplo does not send yet:

- **Events:** `app.down`, `app.up`, `deployment.succeeded|failed`, `server.offline|online`, from what
  changed since the last look. The others (backups, certificates, security) wait for Deplo.
- **Usage:** CPU time, memory peak and traffic from each App's metrics; disk and backups are read
  live when `usage.read` asks.
- **Dedicated addresses** must be on the server itself (the provider routes them there);
  `ip.assign` then gives the App a `deplo.site` name that resolves to the address.

## Examples

- `examples/uptime`: the pilot. Checks every App once a minute, a badge and a button on the App
  page, alerts to a webhook, incidents from `app.down` and `app.up`. Run it with `deplo-ext dev`.
- `examples/debug`: below.

## Debug extension

`examples/debug` asks for every action and exercises every part of the SDK: a page that runs the read
probes, calls any action and shows the theme, and a worker with a schedule, an event and four functions.
Each probe also checks Deplo's answer against the `v1` contract. Development only, never on a real team.

## For Deplo itself

`@deplocloud/sdk/manifest` exports the manifest schema, `parseManifest`, `checkPackage` and the
limits, so Deplo and `deplo-ext` run the same rules. `@deplocloud/sdk/host` is the Extension Host
itself (registry, Giudice, QuickJS runtime, breaker, crons, Shell helpers), with a Postgres store.

A new action, permission or event in `v1` answers four questions (`AGENTS.md`), and
`test/classification.test.ts` fails until every Deplo permission is classified.

## Development

```sh
bun install
bun run lint && bun run typecheck && bun run test
```

## Releasing

Bump `version` in `package.json` in a `chore(release): x.y.z` PR. Once it is merged, the `Release`
workflow publishes to npm through trusted publishing, with provenance; nobody publishes by hand.

## License

MIT
