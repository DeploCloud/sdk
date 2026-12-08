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
manifest.json     identity, permissions, functions, settings, schedules
src/worker.ts     the worker, bundled to worker/index.mjs
src/ui.ts         the page, bundled to dist/index.mjs
src/style.css     copied to dist/style.css when the manifest declares ui.styles
static/           icons, images, fonts, translations (png, webp, jpg, svg, woff2, json)
db/               declarative schema of the extension's own tables (format not fixed yet)
```

## The worker

```ts
import { defineWorker, deplo } from "@deplocloud/sdk";

export default defineWorker({
  onSchedule: {
    async check() {
      for (const app of await deplo.apps.list()) {
        if (app.status === "error") await deplo.apps.restart({ appId: app.id });
      }
    },
  },
});
```

- **Handlers:** `onSchedule` (one per `schedules[].id`), `onEvent`, and `functions` (one per key of
  `actions`). A function triggered by a person receives the user and the active team; a cron or an
  event never does.
- **Runtime:** the worker runs in QuickJS compiled to WebAssembly, without Node, the network or npm at
  runtime. `deplo-ext build` bundles everything and lowers it to **ES2020**.
- **Calls:** every action goes through `globalThis.__deplo.call`, which the Extension Host provides.
  Deplo checks each call against the manifest and the person's permissions: the SDK only adds types.

## The page

```ts
import { defineUI } from "@deplocloud/sdk/ui";

defineUI({
  async mount(root, { deplo }) {
    const apps = await deplo.apps.list();
    root.textContent = `${apps.length} apps`;
  },
});
```

The page runs in a sandboxed iframe. It talks to the Deplo panel over a `MessagePort`; the panel
holds the session token, the page never sees it. The panel's theme arrives as CSS variables with the
same names as Deplo's own (`--background`, `--foreground`, `--primary`, `--border`, `--radius` and the rest),
and updates on its own when the user switches light and dark.

## The v1 actions

| Action | Input | Output |
| --- | --- | --- |
| `apps.list` | `limit?` (default 50, max 200), `offset?` | `App[]` |
| `apps.read` | `appId` | `App & { latestDeployment }` |
| `apps.restart` | `appId` | `{ accepted: true }` as soon as the restart starts |
| `logs.read` | `appId`, `lines?` (1-500, default 200), `container?` | `{ container, lines, truncated }` |

- `App.status` is one of `running`, `stopped`, `deploying`, `busy`, `error`.
- Every other action of the catalog is callable with `deplo.call(name, input)` and gets its types in a
  later `0.x` release.
- Errors are `DeploError` with a stable `code`: `NOT_FOUND`, `FORBIDDEN`, `BAD_INPUT`, `CONFLICT`,
  `RATE_LIMITED`, `UNAVAILABLE`, `TIMEOUT`, `INTERNAL`.

## `deplo-ext`

| Command | What it does |
| --- | --- |
| `init <slug>` | Creates a project. `--no-ui`, `--no-worker`. |
| `check [file.depx]` | Runs Deplo's install checks, signature excluded. Without a file it builds in memory and checks that. |
| `build` | Bundles, writes `checksums.sha256` and the `.depx`, then checks it. |

The checks run in Deplo's order and stop at the first failure: sizes, paths, checksums, manifest,
`static/` files, static analysis (`eval`, `new Function`, remote imports). Slot and event names are
checked for shape only; Deplo checks that they exist.

## Debug extension

`examples/debug` asks for every action and exercises every part of the SDK: a page that runs the read
probes, calls any action and shows the theme, and a worker with a schedule, an event and four functions.
Each probe also checks Deplo's answer against the `v1` contract. Development only, never on a real team.

## For Deplo itself

`@deplocloud/sdk/manifest` exports the manifest schema, `parseManifest`, `checkPackage` and the
limits, so Deplo and `deplo-ext` run the same rules.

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
