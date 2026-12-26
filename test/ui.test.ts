import { afterEach, expect, test } from "bun:test";
import {
  DeploError,
  defineUI,
  type InitMessage,
  isDownload,
  isPanelPath,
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
    lang: "",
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
  expect(shell.root.lang).toBe("it");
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

test("a page reads the query of the panel's address", async () => {
  fakeShell(() => {}, { query: { customer: "u_1" } });
  expect((await defineUI()).query).toEqual({ customer: "u_1" });
  fakeShell(() => {});
  expect((await defineUI()).query).toEqual({});
});

test("isDownload takes a file whose name says its type", () => {
  const takes = (name: unknown, type: unknown = "text/plain", text: unknown = "x") =>
    isDownload({ name, type, text });
  expect(takes("proof 2026-12-26.txt")).toBe(true);
  expect(takes("Müller.TXT")).toBe(true);
  expect(takes("ann.json", "application/json")).toBe(true);
  expect(takes("ips.csv", "text/csv")).toBe(true);
  for (const name of [
    "invoice.bat",
    "report.html",
    "x.hta",
    "a.command",
    "ann.json",
    "txt",
    ".txt",
    ".",
    "..",
    "",
    "a/b.txt",
    "a\\b.txt",
    "a\nb.txt",
    "fattura\u202Etxt.exe",
    "fattura\u202Eexe.txt",
    `${"a".repeat(197)}.txt`,
    null,
  ])
    expect(takes(name) ? name : "refused").toBe("refused");
  expect(takes(`${"a".repeat(196)}.txt`)).toBe(true);
  expect(takes("a.txt", "text/html")).toBe(false);
  expect(takes("a.txt", "toString")).toBe(false);
  expect(takes("a.txt", "text/plain", 1)).toBe(false);
  expect(takes("a.txt", "text/plain", "a".repeat(5 * 1024 * 1024))).toBe(true);
  expect(takes("a.txt", "text/plain", "a".repeat(5 * 1024 * 1024 + 1))).toBe(false);
  for (const v of [null, undefined, "a.txt", {}]) expect(isDownload(v)).toBe(false);
});

test("isPanelPath takes a page of the panel and no other address", () => {
  for (const path of ["/", "/settings/brand?tab=logo#top", "/apis", "/team/api/x", "/a%20b"])
    expect(isPanelPath(path) ? path : "refused").toBe(path);
  for (const path of [
    "/api",
    "/api/login-link/tok",
    "/api?x=1",
    "/x/../api/login-link/tok",
    "/./api/x",
    "/%61pi/x",
    "/x/%2e%2e/api/x",
    "/%",
    "//evil.example",
    "/login?next=https://evil.example",
    "/a\\b",
    "/a\tb",
    "settings",
    `/${"a".repeat(2048)}`,
    null,
  ])
    expect(isPanelPath(path) ? path : "refused").toBe("refused");
});

test("a page hands over a file and opens a page of the panel, only right after a gesture", async () => {
  const sent: PageMessage[] = [];
  fakeShell((m) => sent.push(m));
  const activation = { isActive: true };
  const before = Object.getOwnPropertyDescriptor(navigator, "userActivation");
  Object.defineProperty(navigator, "userActivation", { value: activation, configurable: true });
  try {
    const ui = await defineUI();
    const file = { name: "ann.json", type: "application/json", text: "{}" } as const;
    const code = (run: () => void) => {
      try {
        run();
        return "ok";
      } catch (e) {
        return (e as DeploError).code;
      }
    };
    ui.download(file);
    ui.open("/settings/brand?tab=logo#top");
    for (const bad of [
      { ...file, name: "../ann.json" },
      { ...file, name: "" },
      { ...file, name: "a\nb" },
      { ...file, type: "text/html" as never },
      { ...file, text: "è".repeat(2.5 * 1024 * 1024 + 1) },
    ])
      expect(code(() => ui.download(bad))).toBe("BAD_INPUT");
    for (const path of [
      "settings",
      "",
      "//evil.example",
      "/..//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "https://evil.example",
      "javascript:alert(1)",
    ])
      expect(code(() => ui.open(path)) === "BAD_INPUT" ? "refused" : path).toBe("refused");
    activation.isActive = false;
    expect(code(() => ui.download(file))).toBe("FORBIDDEN");
    expect(code(() => ui.open("/settings"))).toBe("FORBIDDEN");
    await Bun.sleep(10);
    expect(sent).toEqual([
      { type: "download", file },
      { type: "open", path: "/settings/brand?tab=logo#top" },
    ]);
  } finally {
    if (before) Object.defineProperty(navigator, "userActivation", before);
    else delete (navigator as { userActivation?: unknown }).userActivation;
  }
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

/** A `<select>` with the few members the page API reads. */
function fakeSelect(over: object = {}) {
  const option = (label: string, more: object = {}) => ({
    label,
    hidden: false,
    disabled: false,
    selected: false,
    parentElement: null,
    ...more,
  });
  const fired: string[] = [];
  const select = {
    tagName: "SELECT",
    disabled: false,
    multiple: false,
    size: 0,
    labels: [{ cloneNode: () => ({ textContent: " App ", querySelector: () => null }) }],
    options: [
      option("Web", { selected: true }),
      option("Secret", { hidden: true }),
      option("Demo", { parentElement: { tagName: "OPTGROUP", label: "Off", disabled: true } }),
      option("Docs"),
    ],
    getAttribute: () => null,
    getBoundingClientRect: () => ({ x: 1, y: 2, width: 3, height: 4 }),
    focus: () => fired.push("focus"),
    dispatchEvent: (e: Event) => fired.push(e.type),
    ...over,
  };
  return { select, fired };
}

test("a select opens Deplo's dropdown and takes what was picked there", async () => {
  const sent: PageMessage[] = [];
  let picked: number | null = 2;
  fakeShell(
    (m, reply) => {
      sent.push(m);
      reply({ type: "result", id: (m as { id: number }).id, ok: true, value: picked });
    },
    { dropdowns: true },
  );
  const on = new Map<string, (e: object) => void>();
  Object.assign(g.document as object, {
    addEventListener: (type: string, fn: (e: object) => void) => on.set(type, fn),
  });
  g.matchMedia = () => ({ matches: false });
  await defineUI();
  const fire = async (type: string, target: object, over: object = {}) => {
    let prevented = false;
    on.get(type)?.({ target, preventDefault: () => (prevented = true), ...over });
    await Bun.sleep(10);
    return prevented;
  };

  const { select, fired } = fakeSelect();
  expect(await fire("mousedown", select, { button: 0 })).toBe(true);
  expect(sent).toEqual([
    {
      type: "dropdown",
      id: 1,
      options: [
        { label: "Web" },
        { label: "Demo", disabled: true, group: "Off" },
        { label: "Docs" },
      ],
      selected: 0,
      label: "App",
      rect: { x: 1, y: 2, width: 3, height: 4 },
    },
  ]);
  expect(select.options[3]?.selected).toBe(true);
  expect(fired).toEqual(["focus", "input", "change"]);

  picked = null;
  const closed = fakeSelect();
  expect(await fire("keydown", closed.select, { key: "Enter" })).toBe(true);
  expect(closed.fired).toEqual(["focus"]);

  sent.length = 0;
  for (const [type, target, over] of [
    ["keydown", select, { key: "a" }],
    ["mousedown", select, { button: 2 }],
    ["mousedown", select, { button: 0, defaultPrevented: true }],
    ["mousedown", fakeSelect({ multiple: true }).select, { button: 0 }],
    ["mousedown", fakeSelect({ size: 4 }).select, { button: 0 }],
    ["mousedown", { tagName: "INPUT" }, { button: 0 }],
    ["mousedown", fakeSelect({ options: Array(1001).fill({}) }).select, { button: 0 }],
  ] as const)
    expect(await fire(type, target, over)).toBe(false);
  expect(sent).toEqual([]);
  delete g.matchMedia;
});

test("outside Deplo it fails at once with UNAVAILABLE", async () => {
  const self: Record<string, unknown> = {};
  self.parent = self;
  g.window = self;
  const e = await defineUI().catch((x) => x);
  expect(e).toMatchObject({ code: "UNAVAILABLE" });
});
