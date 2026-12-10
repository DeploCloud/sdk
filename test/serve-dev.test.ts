import { expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEV_PERSON, devOps } from "../src/serve/dev.js";

// deplo-ext dev on the Uptime pilot: built, installed on the real host, its worker in QuickJS.
const ROOT = resolve("examples/uptime");

test("dev installs the project and runs its functions in QuickJS", async () => {
  const link = join(ROOT, "node_modules/@deplocloud/sdk");
  if (!existsSync(link)) {
    mkdirSync(join(ROOT, "node_modules/@deplocloud"), { recursive: true });
    symlinkSync(resolve("."), link);
  }
  const d = await devOps(ROOT, "http://localhost:4400");
  const caller = {
    user: { id: DEV_PERSON.id, name: "Developer" },
    teamId: "team_dev",
    locale: "en",
  };
  const nav = await d.ops.nav("team", DEV_PERSON.id, "team_dev");
  expect(nav.entries.flatMap((e) => e.pages.map((p) => p.title))).toEqual(["Uptime"]);
  const apps = await d.ops.call("uptime", "uptime.apps", {}, caller);
  expect(apps).toEqual([
    { id: "app_web", name: "Web", url: "https://web.acme.com" },
    { id: "app_api", name: "API", url: "https://api.acme.com" },
  ]);
  await d.reload();
  expect(await d.ops.call("uptime", "uptime.list", {}, caller)).toEqual({
    checks: [],
    incidents: [],
  });
  await d.stop();
}, 60_000);
