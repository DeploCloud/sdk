import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject, checkFile, init, packProject, readManifest } from "../src/cli/commands.js";
import { depx, linkSdk } from "./fixtures.js";

// Each test starts processes or a bundler: slow on a busy machine.
setDefaultTimeout(60_000);
const cwd = mkdtempSync(join(tmpdir(), "deplo-ext-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

test("init, build and pack produce a package that passes check", async () => {
  init(cwd, "hello-world", true, true, "0.4.0");
  const root = join(cwd, "hello-world");
  await expect(buildProject(root)).rejects.toThrow(/sdk\/ui, which is not installed/);
  linkSdk(root);
  await buildProject(root);
  const worker = await import(join(root, "worker/index.mjs"));
  expect(worker.schedules.tick()).toBe("ok");
  // Without a function a person may use, Deplo shows the page to nobody.
  expect(readManifest(root).actions).toEqual({ "hello-world.hello": "view" });
  expect(worker.functions["hello-world.hello"]()).toMatch(/^Hello/);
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

test("build writes the styles where the manifest puts them, folder included", async () => {
  init(cwd, "nested-css", true, false, "0.4.0");
  expect(readManifest(join(cwd, "nested-css")).actions).toEqual({ "nested-css.open": "view" });
  const root = join(cwd, "nested-css");
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  manifest.ui.styles = "dist/css/style.css";
  writeFileSync(join(root, "manifest.json"), JSON.stringify(manifest));
  await buildProject(root);
  expect(packProject(root).result.ok).toBe(true);
});

describe("styles in more than one file", () => {
  let n = 0;
  const build = async (files: Record<string, string>) => {
    const slug = `split-css-${n++}`;
    init(cwd, slug, true, false, "0.4.0");
    const root = join(cwd, slug);
    mkdirSync(join(root, "src/pages"));
    for (const [path, css] of Object.entries(files)) writeFileSync(join(root, "src", path), css);
    await buildProject(root);
    expect(readdirSync(join(root, "dist")).sort()).toEqual(["index.mjs", "style.css"]);
    return readFileSync(join(root, "dist/style.css"), "utf8");
  };

  test("each @import becomes the file it names, in order and from its own folder", async () => {
    const css = await build({
      "style.css": `@import "./base.css";\n@import url(pages/a;b.css);\n.last{}`,
      "base.css": "\uFEFF.base{}",
      "pages/a;b.css": `@import '../deep.css'`,
      "deep.css": ".deep{}",
    });
    expect(css.replace(/\s/g, "")).toBe(".base{}.deep{}.last{}");
  });

  test("a comment and a string that say @import stay as they are", async () => {
    const css = `/* @import "./no.css"; */\n.a::after { content: "@import './no.css';"; }\n`;
    expect(await build({ "style.css": css })).toBe(css);
  });

  test("an @import that could not work in the page stops the build", async () => {
    for (const [css, why] of [
      ['@import "./gone.css";', /src\/style\.css imports \.\/gone\.css, which is missing/],
      ['@import "https://x.example/a.css";', /only a file of the extension/],
      ['@import "//x.example/a.css";', /only a file of the extension/],
      ['@import "./style.css" print;', /only a file of the extension/],
      ["@import ;", /only a file of the extension/],
      ['@import "./style.css";', /src\/style\.css imports itself/],
    ] as const)
      await expect(build({ "style.css": css })).rejects.toThrow(why);
  });
});

test("a worker that imports a file while it runs is still built as one", async () => {
  init(cwd, "lazy-worker", false, true, "0.4.0");
  const root = join(cwd, "lazy-worker");
  writeFileSync(join(root, "src/late.ts"), "export const late = () => 1;\n");
  writeFileSync(
    join(root, "src/worker.ts"),
    'export const schedules = { tick: async () => (await import("./late.js")).late() };\n',
  );
  await buildProject(root);
  expect(readdirSync(join(root, "worker"))).toEqual(["index.mjs"]);
  const worker = await import(join(root, "worker/index.mjs"));
  expect(await worker.schedules.tick()).toBe(1);

  writeFileSync(join(root, "src/worker.ts"), 'export const load = () => import("node:fs");\n');
  await expect(buildProject(root)).rejects.toThrow(/imports node:fs/);
});

describe("deplo-ext sign", () => {
  const cli = new URL("../src/cli/index.ts", import.meta.url).pathname;
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, cli, ...args], { cwd });
    return { code: r.exitCode, out: `${r.stdout}${r.stderr}` };
  };
  const pair = generateKeyPairSync("ed25519");
  const pem = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const secret = pem.split("\n")[1] as string;
  writeFileSync(join(cwd, "key.pem"), pem, { mode: 0o600 });
  writeFileSync(
    join(cwd, "key.pub.pem"),
    pair.publicKey.export({ format: "pem", type: "spki" }).toString(),
  );

  test("deplo-ext sign reads the key from a file and check --public-key passes", () => {
    writeFileSync(join(cwd, "a.depx"), depx());
    const sign = run("sign", "a.depx", "--key-file", "key.pem");
    expect(sign).toMatchObject({ code: 0, out: expect.stringContaining("signature verified") });
    const check = run("check", "a.depx", "--public-key", "key.pub.pem");
    expect(check).toMatchObject({ code: 0, out: expect.stringContaining("signature verified") });
  });

  test("a refusal leaves the file as it was", () => {
    const zip = depx();
    writeFileSync(join(cwd, "b.depx"), zip);
    expect(run("sign", "b.depx").out).toMatch(/--key-file/);
    expect(run("sign", "--key-file", "key.pem").out).toMatch(/needs a .depx file/);
    expect(run("sign", "b.depx", "--key-file", "key.pub.pem").code).toBe(1);
    expect(readFileSync(join(cwd, "b.depx")).equals(zip)).toBe(true);
  });

  test("check and a wrong command do not print a key either", () => {
    writeFileSync(join(cwd, "d.depx"), depx());
    for (const args of [
      ["check", "d.depx", "--public-key", secret],
      ["check", "d.depx", "--public-key", pem],
      [secret],
      [pem],
    ]) {
      const r = run(...args);
      expect(r.code).toBe(1);
      expect(r.out).not.toContain(secret);
    }
  });

  test("a key given in place of its path is refused and never printed", () => {
    writeFileSync(join(cwd, "c.depx"), depx());
    for (const args of [
      ["c.depx", "--key-file", secret],
      ["c.depx", `--key-file=${pem}`],
      ["c.depx", "--key-file", pem],
      ["c.depx", pem],
      [pem, "--key-file", "key.pem"],
      [secret, "--key-file", "key.pem"],
    ]) {
      const r = run("sign", ...args);
      expect(r.code).toBe(1);
      expect(r.out).not.toContain(secret);
    }
  });
});

test("init refuses a bad slug and an existing directory", () => {
  expect(() => init(cwd, "No", true, true, "0.4.0")).toThrow(/slug/);
  expect(() => init(cwd, "hello-world", true, true, "0.4.0")).toThrow(/already exists/);
});
