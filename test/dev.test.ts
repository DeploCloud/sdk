import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init } from "../src/cli/commands.js";
import { dev } from "../src/cli/dev.js";

const cwd = mkdtempSync(join(tmpdir(), "deplo-dev-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

test("dev serves the page as Deplo does, runs the worker and rebuilds it", async () => {
  init(cwd, "hello-dev", true, true, "0.4.0");
  const root = join(cwd, "hello-dev");
  const { url, close } = await dev(root, 0);
  const run = (headers: Record<string, string> = { "x-deplo-dev": "1" }) =>
    fetch(`${url}/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ kind: "schedule", name: "tick" }),
    });
  try {
    expect(await (await fetch(url)).text()).toContain('sandbox="allow-scripts"');
    const frame = await fetch(`${url}/frame`);
    expect(frame.headers.get("content-security-policy")).toContain("connect-src 'none'");
    expect(await frame.text()).toContain("/files/dist/index.mjs");
    expect((await fetch(`${url}/files/dist/index.mjs`)).status).toBe(200);
    for (const path of [
      "/files/manifest.json",
      "/files/dist/..%2fmanifest.json",
      "/files/src/ui.ts",
    ])
      expect((await fetch(url + path)).status).toBe(404);

    expect(await (await run()).json()).toMatchObject({ result: { ok: true, value: "ok" } });
    // A page of another site cannot send the header, nor reach it under its own name.
    expect((await run({})).status).toBe(403);
    expect((await run({ "x-deplo-dev": "1", host: "evil.test" })).status).toBe(403);

    const worker = join(root, "src/worker.ts");
    writeFileSync(worker, readFileSync(worker, "utf8").replace('"ok"', '"changed"'));
    expect(await (await run()).json()).toMatchObject({ result: { value: "changed" } });
  } finally {
    close();
  }
});
