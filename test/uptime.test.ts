import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Overview } from "../examples/uptime/src/worker.js";
import * as worker from "../examples/uptime/src/worker.js";
import { buildProject, packProject } from "../src/cli/commands.js";
import { DeploError, FakeHost } from "../src/test/index.js";
import { ERROR_CODES } from "../src/ui/index.js";

const source = new URL("../examples/uptime/", import.meta.url).pathname;
const read = (path: string) => JSON.parse(readFileSync(join(source, path), "utf8"));
const manifest = read("manifest.json");
const work = mkdtempSync(join(tmpdir(), "deplo-uptime-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

let host: FakeHost;
let apps: { id: string; teamId: string; name: string; url: string | null; status: string }[];
let logs: string[];
let slack: { text: string; channel?: string }[];
let slackStatus: number;
let restarted: string[];

beforeEach(() => {
  apps = ["shop", "blog"].map((name) => ({
    id: `app_${name}`,
    teamId: "team_1",
    name,
    url: `https://${name}.test`,
    status: "running",
  }));
  logs = [];
  slack = [];
  slackStatus = 200;
  restarted = [];
  host = new FakeHost({
    manifest,
    worker,
    db: read("db/schema.json"),
    settings: { slackWebhook: "https://hooks.slack.com/services/x" },
    answers: {
      "apps.list": (i: { limit: number; offset?: number }) =>
        apps.slice(i.offset ?? 0, (i.offset ?? 0) + i.limit),
      "logs.read": () => ({ container: "c", lines: logs, truncated: false }),
      "apps.restart": (i: { appId: string }) => {
        restarted.push(i.appId);
        return { accepted: true };
      },
      "net.fetch": (i: { body: string }) => {
        if (slackStatus === 200) slack.push(JSON.parse(i.body));
        return { status: slackStatus, headers: {}, body: "no_service", truncated: false };
      },
    },
  });
});

const set = (id: string, status: string) => {
  for (const a of apps) if (a.id === id) a.status = status;
};
const minutes = async (n: number) => {
  for (let i = 0; i < n; i++) await host.schedule("check");
};
const overview = () => host.call<Overview>("uptime.overview");

describe("uptime", () => {
  test("tells Slack, the badge and the page of an outage once, and when it is over", async () => {
    await host.call("uptime.add_check", { appId: "app_shop" });
    expect(host.badges.get("app_shop")).toEqual({ label: "ui.state.unknown", tone: "neutral" });
    expect(host.toasts).toEqual([{ message: "ui.added", kind: "success" }]);
    await minutes(1);
    expect(host.badges.get("app_shop")).toEqual({ label: "ui.state.up", tone: "success" });
    expect(slack).toEqual([]);

    set("app_shop", "error");
    await minutes(1);
    expect(slack).toEqual([]);
    await minutes(3);
    expect(slack).toEqual([
      { text: ":red_circle: <https://shop.test|shop> is down: it is in error." },
    ]);
    expect(host.badges.get("app_shop")?.tone).toBe("error");
    expect(host.drawn.get("app.badge app_shop")?.badge?.label).toBe("ui.state.down");
    expect((await overview()).incidents).toMatchObject([{ name: "shop", endedAt: null }]);

    // A deploy under way says nothing, either way.
    set("app_shop", "deploying");
    await minutes(3);
    expect(slack).toHaveLength(1);
    set("app_shop", "running");
    await minutes(2);
    expect(slack.at(-1)?.text).toBe(":large_green_circle: <https://shop.test|shop> is up again.");
    expect(slack).toHaveLength(2);
    const o = await overview();
    expect(o.incidents[0]?.endedAt).toBeString();
    expect(o.checks).toMatchObject([{ appId: "app_shop", state: "up", reason: null }]);
    expect(o.apps).toEqual([{ id: "app_blog", name: "blog" }]);
    expect(restarted).toEqual([]);
  });

  test("a watched text in the log is an outage, restarted once if asked", async () => {
    await host.call("uptime.add_check", { appId: "app_shop", logText: "FATAL", restart: true });
    logs = ["2026 FATAL no memory"];
    await minutes(5);
    expect(restarted).toEqual(["app_shop"]);
    expect(slack).toHaveLength(1);
    // The button on the app's page changes no option.
    await host.call("uptime.add_check", { appId: "app_shop" });
    expect((await overview()).checks).toMatchObject([{ logText: "FATAL", restart: true }]);
  });

  test("an app someone stopped is down, and never restarted", async () => {
    await host.call("uptime.add_check", { appId: "app_shop", restart: true });
    set("app_shop", "stopped");
    await minutes(3);
    expect(slack[0]?.text).toContain("it is stopped");
    expect(restarted).toEqual([]);
  });

  test("an alert Slack refuses is shown and sent again", async () => {
    await host.call("uptime.set_channel", { channel: "alerts" });
    await host.call("uptime.add_check", { appId: "app_shop" });
    set("app_shop", "error");
    slackStatus = 404;
    await minutes(3);
    expect(await overview()).toMatchObject({ slackError: "404 no_service", channel: "#alerts" });
    slackStatus = 200;
    await minutes(2);
    expect(slack).toEqual([{ text: expect.stringContaining("is down"), channel: "#alerts" }]);
    expect((await overview()).slackError).toBeNull();
    expect(await host.call("uptime.set_channel", { channel: "two words" })).toBe(false);
  });

  test("a paused team is not looked at, and its badges say so", async () => {
    await host.call("uptime.add_check", { appId: "app_shop" });
    await host.call("uptime.pause_all", { paused: true });
    set("app_shop", "error");
    await minutes(3);
    expect(slack).toEqual([]);
    expect(host.badges.get("app_shop")?.label).toBe("ui.state.paused");
    await host.call("uptime.pause_all", { paused: false });
    await minutes(2);
    expect(slack).toHaveLength(1);
    expect(host.badges.get("app_shop")?.label).toBe("ui.state.down");
  });

  test("a deleted app and a removed check leave nothing behind", async () => {
    await host.call("uptime.add_check", { appId: "app_shop" });
    await host.call("uptime.add_check", { appId: "app_blog" });
    await host.call("uptime.remove_check", { appId: "app_blog" });
    expect(host.badges.has("app_blog")).toBe(false);
    apps = apps.filter((a) => a.id !== "app_shop");
    await minutes(1);
    expect(await overview()).toMatchObject({ checks: [], incidents: [] });
  });

  test("a person sees only the checks of the apps they reach", async () => {
    await host.call("uptime.add_check", { appId: "app_shop" });
    apps = apps.filter((a) => a.id !== "app_shop");
    expect((await overview()).checks).toEqual([]);
  });

  test("300 apps going down at once are told over some minutes, inside Deplo's calls", async () => {
    apps = Array.from({ length: 300 }, (_, i) => ({
      id: `app_${String(i).padStart(3, "0")}`,
      teamId: "team_1",
      name: `app ${i}`,
      url: null,
      status: "running",
    }));
    for (const { id } of apps) await host.call("uptime.add_check", { appId: id, logText: "x" });
    for (const a of apps) a.status = "error";
    for (let i = 0; i < 60; i++) {
      await host.schedule("check");
      expect(host.calls.length).toBeLessThanOrEqual(100);
    }
    expect(slack.flatMap((s) => s.text.split("\n"))).toHaveLength(300);
    expect((await overview()).checks.every((c) => c.state === "down")).toBe(true);
  });

  test("a call Deplo refuses for one app stops no other", async () => {
    host.answers["logs.read"] = (i: { appId: string }) => {
      if (i.appId === "app_blog") throw new DeploError("UNAVAILABLE", "no container");
      return { container: "c", lines: ["FATAL"], truncated: false };
    };
    for (const a of apps) await host.call("uptime.add_check", { appId: a.id, logText: "FATAL" });
    await minutes(3);
    expect((await overview()).checks).toMatchObject([
      { name: "blog", state: "up" },
      { name: "shop", state: "down" },
    ]);
  });

  test("builds and packs, every text in Deplo's six languages", async () => {
    const root = join(work, "uptime");
    cpSync(source, root, { recursive: true });
    const sdk = join(root, "node_modules/@deplocloud/sdk");
    mkdirSync(sdk, { recursive: true });
    symlinkSync(new URL("../src", import.meta.url).pathname, join(sdk, "src"));
    writeFileSync(
      join(sdk, "package.json"),
      '{"type":"module","exports":{"./ui":"./src/ui/index.ts"}}',
    );
    await buildProject(root);
    expect(packProject(root).result).toMatchObject({ ok: true });

    const code = ["ui.ts", "worker.ts"].map((f) => readFileSync(join(source, "src", f), "utf8"));
    const used = [...code.join("\n").matchAll(/"(ui\.[a-z][\w.]*)"/gi)]
      .map((m) => m[1] as string)
      .filter((k) => k !== "ui.slot" && k !== "ui.toast");
    const keys = [
      ...["name", "description", "pages./.title", "settings.slackWebhook.label"],
      ...["slots.app.sidebar.title", "slots.app.sidebar.uptime.add_check"],
      ...["slots.app.badge.title", "slots.app.page.title"],
      ...manifest.user_permissions.map((u: { name: string }) => `permissions.${u.name}`),
      ...used,
      ...["app", "state", "since", "options", "reason", "from", "to"].map((c) => `ui.column.${c}`),
      ...["unknown", "up", "down", "paused"].map((s) => `ui.state.${s}`),
      ...["stopped", "error", "log"].map((r) => `ui.reason.${r}`),
      ...ERROR_CODES.map((c) => `ui.errors.${c}`),
    ];
    const files = readdirSync(join(source, "locales"));
    expect(files).toHaveLength(6);
    for (const f of files)
      expect(Object.keys(read(`locales/${f}`)).sort()).toEqual([...new Set(keys)].sort());
  });
});
