import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { QUICKJS_SHA256, quickjsRuntime } from "../dist/host/index.js";

const worker = `
const call = (a, i) => globalThis.__deplo.call(a, i);
export default {
  apiVersion: "v1",
  functions: {
    hi: async (ctx) => ({ got: await call("echo", { n: ctx.input.n }), user: ctx.user.id }),
    spin: async () => { await call("echo", {}); for (;;) {} },
    hog: () => { const a = []; for (;;) a.push("x".repeat(10000)); },
    boom: () => { const e = new Error("nope"); e.code = "CONFLICT"; throw e; },
    big: async () => (await call("big", {})).length,
    log: () => { console.log("hello from the worker"); return 1; },
  },
};`;
const code = new TextEncoder().encode(worker);
const echo = async (action: string, input: unknown) =>
  action === "big" ? "x".repeat(3 << 20) : { action, input };

test("the vendored QuickJS is the pinned release", () => {
  const sha = createHash("sha256")
    .update(readFileSync("dist/host/runtime/qjs-wasi.wasm"))
    .digest("hex");
  expect(sha).toBe(QUICKJS_SHA256);
});

test("a worker runs in QuickJS, calls the host and survives its own faults", async () => {
  const rt = quickjsRuntime();
  await rt.load("t", code, { timeoutMs: 300, memoryLimitMb: 16 });
  const call = (name: string, input: unknown = {}) =>
    rt.invoke("t", { kind: "functions", name, ctx: { input, user: { id: "usr_1" } } }, echo);

  expect(await call("hi", { n: 2 })).toEqual({
    got: { action: "echo", input: { n: 2 } },
    user: "usr_1",
  });
  await expect(call("boom")).rejects.toMatchObject({ code: "CONFLICT", message: "nope" });
  expect(await call("big")).toBe(3 << 20);
  expect(await call("log")).toBe(1);
  expect(rt.logs("t").join("")).toContain("hello from the worker");

  const t0 = Date.now();
  await expect(call("spin")).rejects.toMatchObject({ fault: "timeout", code: "TIMEOUT" });
  await call("hi", { n: 3 }).catch(() => {});
  expect(Date.now() - t0).toBeLessThan(5000);
  await expect(call("hog")).rejects.toMatchObject({ fault: "memory" });
  expect(await call("hi", { n: 4 })).toMatchObject({ got: { input: { n: 4 } } });
  await rt.unload("t");
}, 20_000);

// QuickJS has no URL: the worker gets Deplo's, which must read addresses as the platform does.
test("a worker's URL and URLSearchParams read like the platform's", async () => {
  const cases: [string, string?][] = [
    ["https://Example.COM:443/a/./b/../c?x=1&y=a+b#Frag"],
    ["http://user:pa%20ss@host.acme.com:8080/p%20q/r s?q=ä#h"],
    ["https://[2001:db8::1]:8443/x"],
    ["HTTPS://acme.com"],
    ["https://acme.com/a/b?c", "../d?e=1"],
    ["https://acme.com/a/b", "/root"],
    ["https://acme.com/a/b?z", "#only"],
    ["https://acme.com/a/b", "//other.acme.com/p"],
    ["mailto:ann@acme.com"],
  ];
  const fields = [
    "href",
    "origin",
    "protocol",
    "host",
    "hostname",
    "port",
    "pathname",
    "search",
    "hash",
  ];
  const src = `export default { functions: { parse: ({ input }) => input.cases.map(([u, b]) => {
    const x = b === undefined ? new URL(u) : new URL(b, u);
    return ${JSON.stringify(fields)}.map((f) => x[f]);
  }), bad: ({ input }) => input.map((u) => URL.canParse(u)),
  params: () => { const u = new URL("https://acme.com/?a=1&b=x+y&a=2");
    u.searchParams.set("c", "d e"); u.searchParams.delete("b");
    return [u.searchParams.getAll("a"), u.href, String(new URLSearchParams({ k: "v&w" }))]; } } };`;
  const rt = quickjsRuntime();
  await rt.load("u", new TextEncoder().encode(src), { timeoutMs: 2000, memoryLimitMb: 32 });
  const run = (name: string, input: unknown) =>
    rt.invoke("u", { kind: "functions", name, ctx: { input, user: { id: "usr_1" } } }, echo);
  const native = cases.map(([u, b]) => {
    const x = b === undefined ? new URL(u) : new URL(b, u);
    return fields.map((f) => (x as unknown as Record<string, string>)[f]);
  });
  expect(await run("parse", { cases })).toEqual(native);
  const bad = ["https://", "not a url", "https://a b.com/", "http://acme.com:99999/"];
  expect(await run("bad", bad)).toEqual(bad.map((u) => URL.canParse(u)));
  const u = new URL("https://acme.com/?a=1&b=x+y&a=2");
  u.searchParams.set("c", "d e");
  u.searchParams.delete("b");
  expect(await run("params", {})).toEqual([
    u.searchParams.getAll("a"),
    u.href,
    String(new URLSearchParams({ k: "v&w" })),
  ]);
  await rt.unload("u");
}, 20_000);
