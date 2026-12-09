import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPackage } from "../src/package/check.js";

// Runs the built CLI with Node, the way an author runs it; needs `bun run build` first.
const CLI = resolve("dist/cli/index.js");
const run = (cwd: string, ...args: string[]) =>
  execFileSync("node", [CLI, ...args], { cwd, encoding: "utf8" });

test("init, check and build produce a valid ES2020 package", () => {
  const dir = mkdtempSync(join(tmpdir(), "deplo-ext-"));
  run(dir, "init", "hello-world");
  const root = join(dir, "hello-world");
  mkdirSync(join(root, "node_modules/@deplocloud"), { recursive: true });
  symlinkSync(resolve("."), join(root, "node_modules/@deplocloud/sdk"));

  // The templates compile against the SDK they name.
  execFileSync(resolve("node_modules/.bin/tsc"), ["-p", root], { encoding: "utf8" });
  expect(run(root, "check")).toContain("all checks passed");
  expect(run(root, "build")).toContain("hello-world-0.1.0.depx");
  const r = checkPackage(new Uint8Array(readFileSync(join(root, "hello-world-0.1.0.depx"))));
  expect([...r.files.keys()].sort()).toEqual([
    "checksums.sha256",
    "dist/index.mjs",
    "dist/style.css",
    "manifest.json",
    "worker/index.mjs",
  ]);
  const worker = new TextDecoder().decode(r.files.get("worker/index.mjs"));
  expect(worker).not.toContain("import ");
}, 30_000);

test("a page alone compiles too", () => {
  const dir = mkdtempSync(join(tmpdir(), "deplo-ext-"));
  run(dir, "init", "just-a-page", "--no-worker");
  const root = join(dir, "just-a-page");
  mkdirSync(join(root, "node_modules/@deplocloud"), { recursive: true });
  symlinkSync(resolve("."), join(root, "node_modules/@deplocloud/sdk"));
  execFileSync(resolve("node_modules/.bin/tsc"), ["-p", root], { encoding: "utf8" });
  expect(run(root, "build")).toContain("just-a-page-0.1.0.depx");
}, 30_000);

test("init refuses a bad slug", () => {
  const dir = mkdtempSync(join(tmpdir(), "deplo-ext-"));
  expect(() => run(dir, "init", "X")).toThrow();
});
