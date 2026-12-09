import { expect, test } from "bun:test";
import * as z from "zod";
import { parseDbSchema } from "../src/manifest/db.js";
import { parseManifest } from "../src/manifest/schema.js";
import { openApi } from "../src/package/openapi.js";
import { createTestHost } from "../src/testing/index.js";
import { connect, type Init } from "../src/ui/index.js";
import { createClient } from "../src/v1/client.js";
import { defineWorker, MAX_BODY_BYTES, route, waitFor } from "../src/worker/index.js";
import { uptime } from "./fixtures.js";

const manifest = parseManifest({
  ...uptime(),
  profile: "hosting",
  permissions: ["storage.write", "http.inbound", "jobs.read", "net.fetch.approved: billing"],
  actions: { "keys.make": "manage_monitoring" },
  schedules: undefined,
  routes: [
    { method: "GET", path: "/v1/ping", auth: { bearer: "keys.hash" } },
    { method: "PUT", path: "/v1/items/{itemId}" },
    { method: "POST", path: "/v1/notes" },
  ],
});
const db = parseDbSchema({
  tables: {
    keys: {
      columns: {
        id: { type: "text", primaryKey: true },
        hash: { type: "text" },
        hook: { type: "secret", nullable: true },
        uses: { type: "integer", default: 0 },
      },
      indexes: [{ columns: ["hash"], unique: true }],
    },
  },
});

const deplo = createClient((a, i) =>
  (
    globalThis as unknown as { __deplo: { call(a: string, i: unknown): Promise<unknown> } }
  ).__deplo.call(a, i),
);
const keys = () =>
  deplo.db.table<{ id: string; hash: string; hook: string | null; uses: number }>("keys");

const worker = defineWorker({
  functions: {
    "keys.make": async () => {
      const secret = await deplo.crypto.random();
      await keys().insert({
        id: "k1",
        hash: await deplo.crypto.sha256(secret),
        hook: "s3cr3t",
        uses: 0,
      });
      return { secret };
    },
  },
  routes: {
    "GET /v1/ping": async (ctx) => ({ status: 200, body: { key: ctx.auth?.id } }),
    "PUT /v1/items/{itemId}": (ctx) =>
      waitFor(`job_${ctx.params.itemId}`, {
        timeoutMs: 50,
        continuation: "items.done",
        state: { n: 1 },
      }),
    "POST /v1/notes": route(
      {
        summary: "Add a note",
        body: z.object({ text: z.string().max(5) }),
        query: z.object({ draft: z.enum(["yes", "no"]).optional() }),
        responses: { 201: z.object({ id: z.string() }) },
      },
      (_ctx, input) => {
        const { body } = input();
        if (body.text === "bad") return { status: 200, body: { id: "n1" } };
        return { status: 201, body: { id: body.text === "drift" ? 1 : "n1" } };
      },
    ),
  },
  continuations: {
    "items.done": (c) => ({
      status: c.timedOut ? 202 : 200,
      body: { job: c.job.status, state: c.state },
    }),
  },
});

test("storage: types, defaults, uniqueness, sealing and all-or-nothing batches", async () => {
  const host = createTestHost({ manifest, db });
  await keys().insert({ id: "a", hash: "h1", hook: "x", uses: 0 });
  expect(host.tables.get("keys")?.[0]?.hook).toStartWith("sealed:");
  expect((await keys().first({ id: "a" }))?.hook).toBe("x");
  await expect(keys().insert({ id: "b", hash: "h1", hook: null, uses: 0 })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await expect(
    deplo.db.batch([
      { op: "insert", table: "keys", rows: [{ id: "c", hash: "h3" }] },
      { op: "insert", table: "keys", rows: [{ id: "a", hash: "h4" }] },
    ]),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await keys().count()).toBe(1);
  await keys().insert({ id: "z", hash: "zz", hook: null, uses: 3 });
  expect(
    await keys().select({
      where: { or: [{ uses: { gt: 2 } }, { hash: { contains: "H1" } }] },
      orderBy: [["id", "desc"]],
    }),
  ).toHaveLength(2);
  expect(await keys().update({ id: "z" }, { uses: 4 })).toBe(1);
  await expect(keys().insert({ id: "y", hash: "y", hook: null, uses: 1.5 })).rejects.toMatchObject({
    code: "BAD_INPUT",
  });
});

test("actions outside the manifest are FORBIDDEN; outbound needs a native approval", async () => {
  const host = createTestHost({ manifest, db });
  await expect(deplo.call("teams.provision", {} as never)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(deplo.fetch({ url: "https://billing.acme.com/hook" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  host.approve("billing", "https://billing.acme.com/hook");
  expect((await deplo.fetch({ url: "https://billing.acme.com/other" })).status).toBe(200);
  expect(() => host.approve("other", "https://x.com")).toThrow();
});

test("routes: the bearer is checked against a hash column before the worker runs", async () => {
  const host = createTestHost({ manifest, db });
  const { secret } = await host.run<{ secret: string }>(worker, "keys.make");
  expect((await host.request(worker, "GET", "/v1/ping")).status).toBe(401);
  expect(await host.request(worker, "GET", "/v1/ping", { bearer: secret })).toEqual({
    status: 200,
    body: { key: "k1" },
  });
  expect((await host.request(worker, "GET", "/v1/nope")).status).toBe(404);
});

test("a held request answers through its continuation, settled or timed out", async () => {
  let reads = 0;
  const job = (status: string) => ({
    id: "j",
    status,
    step: null,
    error: null,
    updatedAt: "2026-12-10T00:00:00.000Z",
  });
  const host = createTestHost({
    manifest,
    db,
    actions: { "jobs.read": () => job(++reads > 2 ? "succeeded" : "running") },
  });
  expect(await host.request(worker, "PUT", "/v1/items/7")).toEqual({
    status: 200,
    body: { job: "succeeded", state: { n: 1 } },
  });
  const slow = createTestHost({ manifest, db, actions: { "jobs.read": () => job("running") } });
  expect((await slow.request(worker, "PUT", "/v1/items/7")).status).toBe(202);
});

test("limits: a slow action or invocation is TIMEOUT, a busy key gets 429", async () => {
  const job = {
    id: "j",
    status: "succeeded",
    step: null,
    error: null,
    updatedAt: "2026-12-10T00:00:00.000Z",
  };
  const host = createTestHost({
    manifest,
    db,
    limits: { invocationMs: 20 },
  });
  const stuck = defineWorker({ functions: { "keys.make": () => new Promise(() => {}) } });
  await expect(host.run(stuck, "keys.make")).rejects.toMatchObject({ code: "TIMEOUT" });
  const slow = createTestHost({
    manifest,
    db,
    actions: { "jobs.read": () => new Promise(() => {}) },
    limits: { actionMs: 20 },
  });
  await expect(deplo.call("jobs.read", { jobId: "j" })).rejects.toMatchObject({ code: "TIMEOUT" });
  expect(slow.calls.length).toBe(1);

  const again = createTestHost({
    manifest,
    db,
    actions: { "jobs.read": () => job },
    limits: { perMinute: 2 },
  });
  const { secret } = await again.run<{ secret: string }>(worker, "keys.make");
  for (let i = 0; i < 2; i++)
    expect((await again.request(worker, "GET", "/v1/ping", { bearer: secret })).status).toBe(200);
  const busy = await again.request(worker, "GET", "/v1/ping", { bearer: secret });
  expect(busy).toMatchObject({ status: 429, body: { error: { code: "RATE_LIMITED" } } });
  expect(Number(busy.headers?.["retry-after"])).toBeGreaterThan(0);
  // Another key, or an open route from an address, counts on its own.
  expect((await again.request(worker, "PUT", "/v1/items/1")).status).toBe(200);
  const big = await again.request(worker, "PUT", "/v1/items/2", {
    body: { x: "a".repeat(MAX_BODY_BYTES) },
    ip: "198.51.100.9",
  });
  expect(big).toMatchObject({ status: 400, body: { error: { code: "BAD_INPUT" } } });
});

test("a page calls functions over its port and gets DeploErrors back", async () => {
  const { port1, port2 } = new MessageChannel();
  const init: Init = {
    type: "deplo:init",
    v: 2,
    path: "/",
    theme: { scheme: "light", vars: {} },
    locale: "it",
    messages: { hi: "Ciao {name}" },
    brand: { name: "Acme", logoUrl: null },
    user: { id: "u1", name: "Ada" },
    permissions: ["view_users"],
    area: "instance",
    teamId: null,
  };
  const ctx = connect(init, port1);
  const sent: { type: string; path?: string; panel?: boolean }[] = [];
  port2.onmessage = (e) => {
    const m = e.data;
    sent.push(m);
    if (m.type !== "request") return;
    port2.postMessage(
      m.name === "ok"
        ? { type: "result", id: m.id, ok: true, value: { echo: m.input } }
        : { type: "result", id: m.id, ok: false, error: { code: "FORBIDDEN", message: "no" } },
    );
  };
  expect(await ctx.fn("ok", { a: 1 })).toEqual({ echo: { a: 1 } });
  // expect().rejects never settles on a MessagePort rejection in bun 1.4, so catch it by hand.
  expect(await ctx.fn("nope").catch((e) => e)).toMatchObject({ code: "FORBIDDEN" });
  expect(ctx.t("hi", { name: "Ada" })).toBe("Ciao Ada");
  expect(ctx.can("view_users")).toBe(true);
  // A panel page leaves the frame; the page's own path stays.
  ctx.navigate("/settings/platform/email", { panel: true });
  await new Promise((r) => setTimeout(r, 10));
  expect(sent.at(-1)).toMatchObject({ type: "navigate", panel: true });
  expect(ctx.path).toBe("/");
  port1.close();
  port2.close();
});

test("instance info and partial inserts follow the contract", async () => {
  createTestHost({ manifest, db, instance: { name: "Acme Cloud" } });
  const info = await deplo.instance();
  expect(info).toMatchObject({ url: "https://deplo.test", name: "Acme Cloud", locale: "en" });
  await keys().insert({ id: "p", hash: "h" });
  expect(await keys().first({ id: "p" })).toEqual({ id: "p", hash: "h", hook: null, uses: 0 });
  await expect(keys().insert({ id: "q" })).rejects.toMatchObject({ code: "BAD_INPUT" });
});

test("a route spec checks the input on demand, and an answer off the spec fails", async () => {
  const host = createTestHost({ manifest, db });
  const post = (body: unknown, url = "/v1/notes") => host.request(worker, "POST", url, { body });
  expect(await post({ text: "ok" })).toEqual({ status: 201, body: { id: "n1" } });
  expect(await post({ text: "too long" })).toMatchObject({
    status: 400,
    body: { error: { code: "BAD_INPUT", message: expect.stringContaining("body.text") } },
  });
  expect((await post({ text: "ok" }, "/v1/notes?draft=maybe")).status).toBe(400);
  expect(await post({ text: "drift" })).toMatchObject({
    status: 500,
    body: { error: { message: expect.stringContaining("body.id") } },
  });
  expect((await post({ text: "bad" })).status).toBe(500);
});

test("openapi.json comes from the manifest's routes and the worker's specs", () => {
  const doc = openApi(manifest, worker.routes) as {
    paths: Record<string, Record<string, Record<string, unknown>>>;
  };
  const note = doc.paths["/v1/notes"]?.post as { responses: object };
  expect(note).toMatchObject({
    operationId: "postV1Notes",
    summary: "Add a note",
    parameters: [{ name: "draft", in: "query", required: false }],
    requestBody: {
      required: true,
      content: { "application/json": { schema: { properties: { text: { maxLength: 5 } } } } },
    },
  });
  expect(Object.keys(note.responses)).toEqual(["201", "429", "default"]);
  expect(doc.paths["/v1/ping"]?.get).toMatchObject({ security: [{ key: [] }] });
  expect(doc.paths["/v1/items/{itemId}"]?.put).toMatchObject({
    parameters: [{ name: "itemId", in: "path", required: true }],
  });
  expect(openApi({ ...manifest, routes: undefined })).toBeNull();
});
