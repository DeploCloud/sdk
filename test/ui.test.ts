import { afterEach, expect, test } from "bun:test";
import {
  DeploError,
  defineUI,
  type InitMessage,
  type PageMessage,
  type ShellMessage,
} from "../src/ui/index.js";

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.window;
  delete g.document;
});

/** A fake document and a fake Shell answering on the port the page sends. */
function fakeShell(
  answer: (m: PageMessage, reply: (m: ShellMessage) => void) => void,
  extra: Partial<InitMessage> = {},
) {
  const vars = new Map<string, string>();
  const classes = new Set<string>();
  const root = {
    style: { setProperty: (k: string, v: string) => vars.set(k, v), colorScheme: "" },
    classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)) },
  };
  g.document = { documentElement: root };
  let port: MessagePort | undefined;
  const init: InitMessage = {
    type: "init",
    v: 1,
    lang: "it",
    theme: { mode: "dark", vars: { "--background": "#000", "--primary": "#ededed" } },
    brand: { name: "Acme Deplo", logoUrl: "https://deplo.example/logo.svg" },
    messages: { hello: "Ciao {name}", plain: "{name} resta" },
    ...extra,
  };
  g.window = {
    parent: {
      postMessage(message: unknown, origin: string, transfer: MessagePort[]) {
        expect(message).toEqual({ type: "deplo.connect", v: 1 });
        expect(origin).toBe("*");
        port = transfer[0] as MessagePort;
        port.onmessage = ({ data }) => answer(data, (m) => port?.postMessage(m));
        port.postMessage(init);
      },
    },
  };
  return { vars, classes, root, send: (m: ShellMessage) => port?.postMessage(m) };
}

test("connects, applies the theme and translates with a fallback to the key", async () => {
  const shell = fakeShell(() => {});
  const ui = await defineUI();
  expect([ui.lang, ui.brand.name, ui.theme.mode]).toEqual(["it", "Acme Deplo", "dark"]);
  expect(shell.vars.get("--background")).toBe("#000");
  expect(shell.classes.has("dark")).toBe(true);
  expect(shell.root.style.colorScheme).toBe("dark");
  expect(ui.t("hello", { name: "Kevin" })).toBe("Ciao Kevin");
  expect(ui.t("plain")).toBe("{name} resta");
  expect(ui.t("missing.key")).toBe("missing.key");
});

test("a call resolves its value or rejects with the Shell's code", async () => {
  fakeShell((m, reply) => {
    if (m.type !== "call") return;
    if (m.fn === "ok") reply({ type: "result", id: m.id, ok: true, value: { echo: m.input } });
    else
      reply({ type: "result", id: m.id, ok: false, error: { code: "FORBIDDEN", message: "no" } });
  });
  const ui = await defineUI();
  expect(await ui.call("ok", { a: 1 })).toEqual({ echo: { a: 1 } });
  const e = await ui.call("nope").catch((x: DeploError) => x);
  expect(e).toBeInstanceOf(DeploError);
  expect(e).toMatchObject({ code: "FORBIDDEN" });
});

test("a page sends the path it wants shown, and knows the app a slot opened it from", async () => {
  const sent: PageMessage[] = [];
  fakeShell((m) => sent.push(m), { appId: "prj_1" });
  const ui = await defineUI();
  expect(ui.appId).toBe("prj_1");
  ui.navigate("/settings");
  await Bun.sleep(10);
  expect(sent).toEqual([{ type: "navigate", path: "/settings" }]);
});

test("a theme update is applied and reaches the listeners until they unsubscribe", async () => {
  const shell = fakeShell(() => {});
  const ui = await defineUI();
  const seen: string[] = [];
  const off = ui.onTheme((t) => seen.push(t.mode));
  shell.send({ type: "theme", theme: { mode: "light", vars: { "--background": "#fff" } } });
  await Bun.sleep(10);
  off();
  shell.send({ type: "theme", theme: { mode: "dark", vars: {} } });
  await Bun.sleep(10);
  expect(seen).toEqual(["light"]);
  expect(shell.classes.has("dark")).toBe(true);
  expect(shell.vars.get("--background")).toBe("#fff");
  expect(ui.theme.mode).toBe("dark");
});

test("outside Deplo it fails at once with UNAVAILABLE", async () => {
  const self: Record<string, unknown> = {};
  self.parent = self;
  g.window = self;
  const e = await defineUI().catch((x) => x);
  expect(e).toMatchObject({ code: "UNAVAILABLE" });
});
