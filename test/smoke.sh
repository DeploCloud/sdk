#!/bin/sh
# Runs the built CLI and entry points under plain Node, the runtime Deplo and authors use.
set -eu
root="$PWD"
cli="$root/dist/cli/index.js"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
node -e 'Promise.all(["manifest", "package", "ui"].map((e) => import(`@deplocloud/sdk/${e}`))).then(([m, p, u]) => { if (!m.parseDbSchema || !p.checkPackage || !u.defineUI) process.exit(1) })'
# /ui runs in a browser: nothing in it may reach for Node.
if grep -l 'from "node:' dist/ui/*.js; then exit 1; fi
cd "$dir"
node "$cli" init smoke-test
cd smoke-test
node "$cli" build
node "$cli" pack
node "$cli" check --deplo 0.9.1
# The debug extension, built and checked through the CLI.
cp -R "$root/examples/debug" "$dir/debug"
mkdir -p "$dir/debug/node_modules/@deplocloud"
ln -s "$root" "$dir/debug/node_modules/@deplocloud/sdk"
cd "$dir/debug"
node "$cli" build
node "$cli" pack
node "$cli" check --deplo 0.9.1
