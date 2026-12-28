#!/bin/sh
# Runs the built CLI and entry points under plain Node, the runtime Deplo and authors use.
set -eu
root="$PWD"
cli="$root/dist/cli/index.js"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
node -e 'Promise.all(["manifest", "package", "ui", "test"].map((e) => import(`@deplocloud/sdk/${e}`))).then(([m, p, u, t]) => { if (!m.parseDbSchema || !p.checkPackage || !u.defineUI || !t.FakeHost) process.exit(1) })'
# /ui runs in a browser: nothing in it may reach for Node.
if grep -l 'from "node:' dist/ui/*.js; then exit 1; fi
cd "$dir"
node "$cli" init smoke-test
cd smoke-test
mkdir -p node_modules/@deplocloud
ln -s "$root" node_modules/@deplocloud/sdk
node "$cli" build
node "$cli" pack
node "$cli" check --deplo 0.9.1
# The examples, built and checked through the CLI.
for example in debug uptime; do
  cp -R "$root/examples/$example" "$dir/$example"
  mkdir -p "$dir/$example/node_modules/@deplocloud"
  ln -s "$root" "$dir/$example/node_modules/@deplocloud/sdk"
  cd "$dir/$example"
  node "$cli" build
  node "$cli" pack
  node "$cli" check --deplo 0.9.2
done
