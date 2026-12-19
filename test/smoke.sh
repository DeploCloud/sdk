#!/bin/sh
# Runs the built CLI and entry points under plain Node, the runtime Deplo and authors use.
set -eu
root="$PWD"
cli="$root/dist/cli/index.js"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
node -e 'Promise.all([import("@deplocloud/sdk/manifest"), import("@deplocloud/sdk/package")]).then(([m, p]) => { if (!m.parseManifest || !p.checkPackage) process.exit(1) })'
cd "$dir"
node "$cli" init smoke-test
cd smoke-test
node "$cli" build
node "$cli" pack
node "$cli" check --deplo 0.9.1
# The debug extension, built and checked through the CLI.
cp -R "$root/examples/debug" "$dir/debug"
cd "$dir/debug"
node "$cli" build
node "$cli" pack
node "$cli" check --deplo 0.9.1
