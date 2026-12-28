import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init } from "../src/cli/commands.js";
import { dev } from "../src/cli/dev.js";
import { linkSdk } from "./fixtures.js";

// It bundles three times: slow on a busy machine.
setDefaultTimeout(60_000);
const cwd = mkdtempSync(join(tmpdir(), "deplo-dev-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

test("dev serves the page as Deplo does, runs the worker and rebuilds it", async () => {
  init(cwd, "hello-dev", true, true, "0.4.0");
  const root = join(cwd, "hello-dev");
  linkSdk(root);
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
    const html = await frame.text();
    expect(html).toContain("/files/dist/index.mjs");
    // The defaults come first, so the extension's own styles win.
    expect(html.indexOf("/base.css")).toBeLessThan(html.indexOf("/files/dist/style.css"));
    expect(await (await fetch(`${url}/base.css`)).text()).toContain("--font-sans");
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

    const manifest = join(root, "manifest.json");
    const m = JSON.parse(readFileSync(manifest, "utf8"));
    const hosting = {
      profile: "hosting",
      permissions: [...m.permissions, "teams.suspend"],
      webhooks: [{ id: "billing", label: "Billing", sync: true, public: true }],
    };
    writeFileSync(manifest, JSON.stringify({ ...m, ...hosting }));
    writeFileSync(
      join(root, "dev.json"),
      JSON.stringify({ answers: { "teams.suspend": { accepted: true } } }),
    );
    const worker = join(root, "src/worker.ts");
    writeFileSync(
      worker,
      `${readFileSync(worker, "utf8")}
export const webhooks = {
  async billing({ path, ip }) {
    const { accepted } = await __deplo.call("teams.suspend", { teamId: "t" });
    return { status: 200, body: JSON.stringify({ path, ip, accepted }) };
  },
};
`,
    );
    const hook = await fetch(`${url}/run`, {
      method: "POST",
      headers: { "x-deplo-dev": "1" },
      body: JSON.stringify({ kind: "webhook", name: "billing", input: { path: "v1/ping" } }),
    });
    expect(await hook.json()).toMatchObject({
      result: {
        ok: true,
        value: { status: 200, body: '{"path":"v1/ping","ip":null,"accepted":true}' },
      },
    });

    writeFileSync(
      manifest,
      JSON.stringify({ ...m, permissions: [...m.permissions, "storage.read", "storage.write"] }),
    );
    mkdirSync(join(root, "db"), { recursive: true });
    writeFileSync(
      join(root, "db/schema.json"),
      JSON.stringify({
        tables: { notes: { columns: { id: { type: "text" } }, primaryKey: ["id"] } },
      }),
    );
    writeFileSync(
      worker,
      readFileSync(worker, "utf8").replace(
        '"ok"',
        '__deplo.call("storage.insert", { table: "notes", rows: [{ id: "a" }] })',
      ),
    );
    expect(await (await run()).json()).toMatchObject({ result: { ok: true, value: { count: 1 } } });
  } finally {
    close();
  }
});
