import type { ManifestInput } from "../src/manifest/schema.js";

// The Uptime manifest from the design (extension-package.md section 3), on the quickjs runtime.
export const uptime = (): ManifestInput => ({
  schemaVersion: 1,
  slug: "uptime",
  name: "Uptime",
  description: "Checks that apps answer and alerts on Slack.",
  version: "1.2.0",
  author: { name: "Acme Labs", url: "https://acme.example" },
  license: "MIT",
  compat: { apiVersion: "v1", deploMin: "0.9.0", deploMax: null },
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
  },
  settings: { slackWebhook: { type: "secret", required: true, label: "Slack webhook" } },
  schedules: [{ id: "check", cron: "* * * * *" }],
  ui: {
    entry: "dist/index.mjs",
    styles: "dist/style.css",
    icon: "static/icon.svg",
    pages: [{ path: "/", title: "Uptime" }],
  },
  worker: { entry: "worker/index.mjs", runtime: "quickjs", timeoutMs: 10000, memoryLimitMb: 32 },
  storage: { quotaMb: 25 },
});
