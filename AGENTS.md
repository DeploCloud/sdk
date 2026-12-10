# AGENTS.md

`@deplocloud/sdk`: the `v1` contract between Deplo and its extensions, the Extension Host and
`deplo-ext`. Read `README.md` first; Bun only (`bun install`, `bun run test`).

## Every new feature and the extensions

Anything that adds an action, a Deplo permission or an event to `v1` answers four questions in the
same commit:

1. **Can an extension use it?** An action in `ACTIONS` (or `INSTANCE_ACTIONS`, profile only) with
   its row in `ACTION_META`, or a line in `NOT_ON_A_BADGE` saying why never.
2. **A new permission:** carried by an action, or in `NOT_ON_A_BADGE` (and `NEVER_GRANTED` when not
   even a function may use it). `test/classification.test.ts` fails until it is one or the other.
3. **Does it work with nobody behind it?** The `p` flag in `ACTION_META` marks an action that needs
   a person; a cron, an event or a request never has one.
4. **Should extensions hear about it?** An entry in `EVENTS`, `sensitive` when it says something
   about the instance's security.

## Rules

- **The SDK is convenience, never security.** Every call is decided again by the Giudice
  (`src/host/judge.ts`); a check only in the SDK is not a check.
- **Comments are few and short**, about 3 lines; the reasoning goes in the plan or the README.
- **Commits are Conventional Commits**, `type(scope): summary`, 50 characters or fewer.
