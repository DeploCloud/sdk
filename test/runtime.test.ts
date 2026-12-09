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
