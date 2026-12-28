import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checksumsFile } from "../src/package/check.js";
import { writeZip } from "../src/package/zip.js";

/** Points a project's @deplocloud/sdk/ui at this repo's source: no install and no build needed. */
export function linkSdk(root: string): void {
  const sdk = join(root, "node_modules/@deplocloud/sdk");
  mkdirSync(sdk, { recursive: true });
  symlinkSync(new URL("../src", import.meta.url).pathname, join(sdk, "src"));
  writeFileSync(
    join(sdk, "package.json"),
    '{"type":"module","exports":{"./ui":"./src/ui/index.ts"}}',
  );
}

const enc = (s: string) => new TextEncoder().encode(s);

/** The full example of extension-package.md §3. */
export const exampleManifest = () => ({
  schemaVersion: 1,
  slug: "uptime",
  name: "Uptime",
  description: "Checks that apps answer and alerts on Slack.",
  version: "1.2.0",
  author: { name: "Acme Labs", url: "https://acme.example" },
  license: "MIT",
  compat: { apiVersion: "v1", deploMin: "0.9.0", deploMax: null as string | null },
  permissions: [
    "apps.list",
    "apps.read",
    "apps.restart",
    "logs.read",
    "net.fetch: hooks.slack.com",
    "storage.write",
    "cron",
    "ui.slot: app.sidebar",
  ],
  user_permissions: [
    {
      name: "ext.uptime.add_check",
      label: "Add a check to an app",
      reach: "resource",
      defaults: { owner: true, member: true, viewer: false },
    },
    {
      name: "ext.uptime.manage_slack",
      label: "Choose the team's Slack channel",
      reach: "team",
      defaults: { owner: true, member: false, viewer: false },
    },
  ],
  actions: {
    "uptime.add_check": "ext.uptime.add_check",
    "uptime.set_channel": "ext.uptime.manage_slack",
    "uptime.pause_all": "manage_monitoring",
  } as Record<string, string>,
  settings: { slackWebhook: { type: "secret", required: true, label: "Slack webhook" } },
  schedules: [{ id: "check", cron: "* * * * *" }],
  slots: {
    "app.sidebar": {
      title: "Uptime",
      page: "/",
      actions: [{ label: "Check this app", function: "uptime.add_check" }],
    },
  },
  ui: {
    entry: "dist/index.mjs",
    styles: "dist/style.css",
    icon: "static/icon.svg",
    pages: [{ path: "/", title: "Uptime" }],
  },
  worker: { entry: "worker/index.mjs", runtime: "quickjs", timeoutMs: 10000, memoryLimitMb: 32 },
  storage: { quotaMb: 25 },
});

/** The files of a valid package for the example manifest, checksums.sha256 not yet added. */
export function exampleFiles(manifest: unknown = exampleManifest()): Map<string, Uint8Array> {
  return new Map([
    ["manifest.json", enc(JSON.stringify(manifest))],
    ["dist/index.mjs", enc("document.body.textContent = 'uptime';\n")],
    ["dist/style.css", enc("body { margin: 0; }\n")],
    ["static/icon.svg", enc('<svg xmlns="http://www.w3.org/2000/svg"/>\n')],
    ["worker/index.mjs", enc("export function check() { return 1; }\n")],
  ]);
}

/** Adds checksums.sha256 (unless told not to) and zips. */
export function depx(files = exampleFiles(), withChecksums = true): Uint8Array {
  const all = new Map(files);
  if (withChecksums) all.set("checksums.sha256", enc(checksumsFile(all)));
  return writeZip(all);
}

/** Finds the central directory record of `name` and lets a test rewrite it. */
export function patchCentral(
  zip: Uint8Array,
  name: string,
  patch: (v: DataView, at: number) => void,
) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const want = enc(name);
  for (let i = 0; i + 46 < zip.length; i++) {
    if (v.getUint32(i, true) !== 0x02014b50) continue;
    const n = v.getUint16(i + 28, true);
    if (n === want.length && zip.subarray(i + 46, i + 46 + n).every((b, j) => b === want[j]))
      return patch(v, i);
  }
  throw new Error(`no central record for ${name}`);
}

export { enc };
