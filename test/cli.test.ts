import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject, checkFile, init, packProject } from "../src/cli/commands.js";

const cwd = mkdtempSync(join(tmpdir(), "deplo-ext-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

test("init, build and pack produce a package that passes check", async () => {
  init(cwd, "hello-world", true, true, "0.4.0");
  const root = join(cwd, "hello-world");
  await buildProject(root);
  const worker = await import(join(root, "worker/index.mjs"));
  expect(worker.schedules.tick()).toBe("ok");
  expect(existsSync(join(root, "dist/style.css"))).toBe(true);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  expect(pkg.devDependencies.rolldown).toMatch(/^\^1\./);

  const { path, result } = packProject(root);
  expect(result.ok).toBe(true);
  expect(path.endsWith("hello-world-0.1.0.depx")).toBe(true);
  expect(checkFile(path, "0.9.1")).toMatchObject({ ok: true, verified: false });
  if (result.ok) expect(result.files).toContain("checksums.sha256");
});

test("a worker-only project packs without dist/", async () => {
  init(cwd, "only-worker", false, true, "0.4.0");
  const root = join(cwd, "only-worker");
  await buildProject(root);
  const { result } = packProject(root);
  expect(result).toMatchObject({
    ok: true,
    files: ["checksums.sha256", "manifest.json", "worker/index.mjs"],
  });
});

test("init refuses a bad slug and an existing directory", () => {
  expect(() => init(cwd, "No", true, true, "0.4.0")).toThrow(/slug/);
  expect(() => init(cwd, "hello-world", true, true, "0.4.0")).toThrow(/already exists/);
});
