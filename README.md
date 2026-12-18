# @deplocloud/sdk

Build and check extensions for [Deplo](https://deplo.build): the manifest schema, the `.depx`
install checks, and the `deplo-ext` command that turns a project into a package.

> **0.x, preview.** Deplo cannot run extensions yet and the contract can still change between minor
> versions. Worker and page APIs come in a later release.

## Install

```sh
bun add -d @deplocloud/sdk rolldown   # rolldown only if you run deplo-ext build
```

`rolldown` is an optional peer dependency: `/manifest`, `/package`, `pack` and `check` work without
it, so a server that only checks packages never installs its native binary.

## Entry points

| Entry | What it gives you |
| --- | --- |
| `@deplocloud/sdk/manifest` | The strict `manifest.json` schema (`parseManifest`), the permission catalog names and `NEVER_GRANTED`. |
| `@deplocloud/sdk/package` | `checkPackage(bytes, options)`: the install checks Deplo runs on a `.depx`, in order, first failure stops. |
| `deplo-ext` (bin) | The command below. |

## `deplo-ext`

| Command | What it does |
| --- | --- |
| `init <slug>` | Creates a minimal extension in `./<slug>`. `--no-ui` or `--no-worker` leaves one part out. |
| `build` | Bundles `src/worker.ts` to `worker/` (ES2020) and `src/ui.ts` to `dist/` with Rolldown, an optional peer dependency: `bun add -d rolldown` (`init` adds it). |
| `pack` | Writes `checksums.sha256` and `<slug>-<version>.depx`, then checks it. |
| `check [file.depx]` | Runs the install checks on a package (default: the one `pack` would write). `--deplo <version>` checks `compat`, `--public-key <pem>` verifies the signature. |

## Development

```sh
bun install
bun run lint && bun run typecheck && bun run test
```

Releases are published by CI: a merged PR that bumps `version` in `package.json` triggers
`release.yml`, which publishes to npm through trusted publishing.

## License

MIT
