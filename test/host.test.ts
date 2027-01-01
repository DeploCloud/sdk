import { describe, expect, test } from "bun:test";
import { type Caller, fetchDestination } from "../src/manifest/index.js";
import { CALLS_PER_RUN, DeploError, FakeHost, type HostOptions } from "../src/test/index.js";
import { exampleManifest } from "./fixtures.js";

type Call = (action: string, input?: unknown) => Promise<unknown>;
const call: Call = (action, input = {}) =>
  (globalThis as unknown as { __deplo: { call: Call } }).__deplo.call(action, input);

const db = {
  tables: {
    checks: {
      columns: {
        id: { type: "text" },
        ms: { type: "integer", nullable: true },
        ok: { type: "boolean", default: false },
        label: { type: "text", nullable: true },
        at: { type: "timestamptz", default: "now" },
      },
      primaryKey: ["id"],
    },
  },
};

/** A host over the example manifest, whose one function is `body`. */
function hostWith(body: () => unknown, extra: Partial<HostOptions> = {}, permissions?: string[]) {
  const manifest = exampleManifest();
  if (permissions)
    Object.assign(manifest, { permissions: [...manifest.permissions, ...permissions] });
  const fn = Object.keys(manifest.actions ?? {})[0] as string;
  const host = new FakeHost({ manifest, worker: { functions: { [fn]: body } }, db, ...extra });
  return { host, run: () => host.call(fn) };
}
const code = (p: Promise<unknown>) => p.then(() => "ok").catch((e) => e.code);

describe("FakeHost", () => {
  test("refuses what the manifest does not declare, and what has no answer", async () => {
    const { host, run } = hostWith(async () => [
      await code(call("servers.read")),
      await code(call("apps.read", { appId: "a" })),
      await code(call("settings.read", { name: "nothing" })),
      await code(call("net.fetch", { url: "https://elsewhere.test/" })),
      await code(call("ui.slot", { slot: "app.sidebar", appId: "a", badge: { label: "" } })),
    ]);
    expect(await run()).toEqual([
      "FORBIDDEN",
      "UNAVAILABLE",
      "BAD_INPUT",
      "FORBIDDEN",
      "BAD_INPUT",
    ]);
    expect(host.calls.map((c) => c.error)).toHaveLength(5);
    expect(await code(host.call("not.declared"))).toBe("FORBIDDEN");
    expect(await code(host.schedule("not-declared"))).toBe("NOT_FOUND");
  });

  test("refuses a storage answer over 8 MB, and a run that reads over 64 MB", async () => {
    const said = (p: Promise<unknown>) => p.then(() => "ok").catch((e) => e.message);
    const read = (limit: number) =>
      call("storage.select", { table: "checks", columns: ["label"], limit });
    const { run } = hostWith(
      async () => {
        for (let i = 0; i < 9; i++)
          await call("storage.insert", {
            table: "checks",
            rows: [{ id: String(i), label: "x".repeat(1024 * 1024 - 50) }],
          });
        const whole = await said(read(9));
        const parts = [];
        for (let i = 0; i < 9; i++) parts.push(await said(read(8)));
        return [whole, parts.at(7), parts.at(8)];
      },
      {},
      ["storage.read"],
    );
    expect(await run()).toEqual([
      "One answer may hold 8 MB: ask for fewer rows or columns.",
      "ok",
      "One run may read 64 MB of storage.",
    ]);
  });

  test("refuses a GET with a body, as Deplo does", async () => {
    const url = "https://hooks.slack.com/";
    const { run } = hostWith(
      async () => [
        await code(call("net.fetch", { url, body: "x" })),
        await code(call("net.fetch", { url, method: "POST", body: "x" })),
        await code(call("net.fetch", { url, timeoutMs: 1500 })),
        await code(call("net.fetch", { url, timeoutMs: 8001 })),
      ],
      { answers: { "net.fetch": { status: 200 } } },
    );
    expect(await run()).toEqual(["BAD_INPUT", "ok", "ok", "BAD_INPUT"]);
  });

  test("answers from a value or a function, which may refuse", async () => {
    const { host, run } = hostWith(() => call("apps.read", { appId: "a" }), {
      answers: { "apps.read": (i: { appId: string }) => ({ id: i.appId }) },
    });
    expect(await run()).toEqual({ id: "a" });
    host.answers["apps.read"] = () => {
      throw new DeploError("NOT_FOUND", "No such app.");
    };
    expect(await code(run())).toBe("NOT_FOUND");
  });

  test("a header the server repeats comes back joined, cookies included", async () => {
    const { run } = hostWith(() => call("net.fetch", { url: "https://hooks.slack.com/" }), {
      fetch: (async () =>
        new Response("", {
          headers: [
            ["set-cookie", "a=1"],
            ["set-cookie", "b=2"],
          ],
        })) as unknown as typeof fetch,
    });
    expect(await run()).toMatchObject({ headers: { "set-cookie": "a=1, b=2" } });
  });

  test("keeps badges and toasts, and a toast needs a click", async () => {
    const { host, run } = hostWith(
      async () => {
        await call("ui.slot", { slot: "app.sidebar", appId: "a", badge: { label: "Up" } });
        await call("ui.toast", { message: "hi" });
      },
      {},
      ["ui.toast"],
    );
    await run();
    expect(host.badges.get("a")).toEqual({ label: "Up", tone: "neutral" });
    expect(host.toasts).toEqual([{ message: "hi", kind: "info" }]);
    const [id] = (host.manifest.schedules ?? []).map((s) => s.id);
    host.worker.schedules = { [id as string]: () => call("ui.toast", { message: "hi" }) };
    expect(await code(host.schedule(id as string))).toBe("BAD_INPUT");
  });

  test("a run says five toasts, and the next run five more", async () => {
    const { host, run } = hostWith(
      async () => {
        for (let i = 0; i < 5; i++) await call("ui.toast", { message: "hi" });
        return code(call("ui.toast", { message: "one too many" }));
      },
      {},
      ["ui.toast"],
    );
    expect([await run(), await run()]).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);
    expect(host.toasts).toHaveLength(10);
  });

  test("stops a run at Deplo's number of calls", async () => {
    const { run } = hostWith(
      async () => {
        for (let i = 0; i < CALLS_PER_RUN; i++) await call("storage.read", { key: "k" });
        return code(call("storage.read", { key: "k" }));
      },
      {},
      ["storage.read"],
    );
    expect(await run()).toBe("RATE_LIMITED");
  });

  test("keeps tables as Postgres does", async () => {
    const at = "2026-01-01T00:00:00.000Z";
    const table = "checks";
    const { run } = hostWith(
      async () => {
        await call("storage.insert", {
          table,
          rows: [
            { id: "a", ms: 5, at },
            { id: "b", at: "2026-01-01T02:00:00+01:00" },
            { id: "c", ms: 9 },
          ],
        });
        const ids = async (input: object) =>
          ((await call("storage.select", { table, columns: ["id"], ...input })) as { id: string }[])
            .map((r) => r.id)
            .join("");
        return {
          taken: await code(call("storage.insert", { table, rows: [{ id: "a" }] })),
          missing: await code(call("storage.insert", { table, rows: [{ ms: 1 }] })),
          column: await code(call("storage.select", { table, where: { nope: 1 } })),
          older: await ids({ where: { at: { lte: "2026-01-01T01:00:00Z" } } }),
          isNull: await ids({ where: { ms: null } }),
          // Null compares to nothing, and sorts after every value.
          notFive: await ids({ where: { ms: { ne: 5 } } }),
          sorted: await ids({ orderBy: [{ column: "ms", direction: "desc" }] }),
          updated: await call("storage.update", { table, where: { id: "b" }, set: { ok: true } }),
          ok: await ids({ where: { ok: true } }),
          gone: await call("storage.delete", { table, where: { ms: { gt: 0 } } }),
          left: await ids({}),
        };
      },
      {},
      ["storage.read"],
    );
    expect(await run()).toEqual({
      taken: "CONFLICT",
      missing: "BAD_INPUT",
      column: "BAD_INPUT",
      older: "ab",
      isNull: "b",
      notFive: "c",
      sorted: "bca",
      updated: { count: 1 },
      ok: "b",
      gone: { count: 2 },
      left: "b",
    });
  });
});

describe("FakeHost keeps values as Postgres does", () => {
  const table = "checks";
  const rows = [
    { id: "a", ms: 1 },
    { id: "b", ms: 2 },
  ];
  const seeded = (body: () => unknown) =>
    hostWith(
      async () => {
        await call("storage.insert", { table, rows });
        return body();
      },
      {},
      ["storage.read"],
    ).run();
  const select = (input: object = {}) =>
    call("storage.select", { table, orderBy: [{ column: "id" }], ...input });

  test("a value that is not of its column's type is BAD_INPUT, wherever it is given", async () => {
    const insert = (row: object) =>
      code(call("storage.insert", { table, rows: [{ id: "c" }, { id: "d", ...row }] }));
    const answers = await seeded(async () => [
      await insert({ ms: "many" }),
      await insert({ ms: 1.5 }),
      await insert({ ms: 2 ** 31 }),
      await insert({ ok: "maybe" }),
      await insert({ at: "yesterday-ish" }),
      await insert({ at: 1767225600000 }),
      await code(call("storage.update", { table, where: { id: "a" }, set: { ms: "many" } })),
      await code(select({ where: { ms: true } })),
      await code(call("storage.delete", { table, where: { at: { lt: "soon" } } })),
      await select({ columns: ["id", "ms"] }),
    ]);
    expect(answers).toEqual([...Array(9).fill("BAD_INPUT"), rows]);
  });

  test("an update cannot empty a required column or take another row's key", async () => {
    const update = (where: object, set: object) =>
      code(call("storage.update", { table, where, set }));
    const answers = await seeded(async () => [
      await update({ id: "a" }, { ok: null }),
      await update({ id: "a" }, { id: "b" }),
      await update({ ms: { gt: 0 } }, { id: "c" }),
      await update({ id: "a" }, { id: "a", ms: 1 }),
      await select({ columns: ["id", "ms"] }),
    ]);
    expect(answers).toEqual(["BAD_INPUT", "CONFLICT", "CONFLICT", "ok", rows]);
  });

  test("a value comes back in its column's type", async () => {
    const answers = await seeded(async () => {
      await call("storage.update", { table, where: { id: "a" }, set: { ms: "7", label: 5 } });
      return select({ columns: ["ms", "label"], where: { label: 5 } });
    });
    expect(answers).toEqual([{ ms: 7, label: "5" }]);
  });

  test("a time comes back in UTC, written as Postgres writes it", async () => {
    const times = ["2026-01-01T00:00:00.000Z", "2026-01-01T02:00:00.120+02:00", "2026-01-01"];
    const answers = (await seeded(async () => {
      await call("storage.delete", { table, where: { ms: { gt: 0 } } });
      await call("storage.insert", {
        table,
        rows: [...times.map((at, i) => ({ id: `t${i}`, ms: 1, at })), { id: "t3", ms: 1 }],
      });
      return select({ columns: ["at"] });
    })) as { at: string }[];
    expect(answers.slice(0, 3).map((r) => r.at)).toEqual([
      "2026-01-01T00:00:00+00:00",
      "2026-01-01T00:00:00.12+00:00",
      "2026-01-01T00:00:00+00:00",
    ]);
    expect(answers[3]?.at).toMatch(/^[\d-]+T[\d:.]+\+00:00$/);
  });
});

describe("FakeHost with the 0.14 calls", () => {
  const table = "checks";

  test("like needs text and matches without case in FakeHost", async () => {
    const { run } = hostWith(
      async () => {
        await call("storage.insert", {
          table,
          rows: [
            { id: "a", label: "Ann Smith", ms: 1 },
            { id: "b", label: "100% È\nBob" },
            { id: "c", label: "1000 (bob)" },
            { id: "d" },
          ],
        });
        const ids = async (where: object) =>
          ((await call("storage.select", { table, columns: ["id"], where })) as { id: string }[])
            .map((r) => r.id)
            .join("");
        return {
          anywhere: await ids({ label: { like: "%SMITH%" } }),
          whole: await ids({ label: { like: "ann" } }),
          one: await ids({ label: { like: "ann_smith" } }),
          acrossLines: await ids({ label: { like: "%è_bob" } }),
          escaped: await ids({ label: { like: "100\\%%" } }),
          literal: await ids({ label: { like: "%(bob)" } }),
          withAnother: await ids({ label: { like: "%bob%", ne: "1000 (bob)" } }),
          number: await code(call("storage.select", { table, where: { ms: { like: "1" } } })),
          notText: await code(call("storage.select", { table, where: { label: { like: 1 } } })),
          deleted: await call("storage.delete", { table, where: { label: { like: "%bob%" } } }),
        };
      },
      {},
      ["storage.read"],
    );
    expect(await run()).toEqual({
      anywhere: "a",
      whole: "",
      one: "a",
      acrossLines: "b",
      escaped: "b",
      literal: "c",
      withAnother: "b",
      number: "BAD_INPUT",
      notText: "BAD_INPUT",
      deleted: { count: 2 },
    });
  });

  test("answers an instance action from answers, after its permission and its input", async () => {
    const manifest = {
      ...exampleManifest(),
      profile: "hosting",
      permissions: [...exampleManifest().permissions, "teams.suspend", "teams.rename"],
    };
    const { host, run } = hostWith(
      async () => [
        await call("teams.suspend", { teamId: "t" }),
        await code(call("teams.suspend", { teamId: "t", payUrl: "http://pay.example" })),
        await code(call("teams.rename", { teamId: "t", name: "B" })),
        await code(call("teams.close", { teamId: "t" })),
      ],
      { manifest, answers: { "teams.suspend": { accepted: true } } },
    );
    expect(await run()).toEqual([{ accepted: true }, "BAD_INPUT", "UNAVAILABLE", "FORBIDDEN"]);
    expect(host.calls).toHaveLength(4);
  });

  test("a function is told who clicked, and nothing else is", async () => {
    const body = (_input: unknown, caller: unknown) => caller ?? "nobody";
    const { host } = hostWith(() => null, {
      worker: { functions: { "uptime.add_check": body }, schedules: { check: body } },
    });
    const own = exampleManifest().user_permissions.map((p) => p.name);
    expect(own.length).toBeGreaterThan(0);
    const all: Caller = { userId: "user_1", name: "Test user", permissions: own };
    expect(await host.call("uptime.add_check")).toEqual(all);
    const some = { name: "Ann", permissions: ["ext.uptime.add_check"] };
    expect(await host.call("uptime.add_check", {}, some)).toEqual({ userId: "user_1", ...some });
    expect(await host.schedule("check")).toBe("nobody");
  });

  test("a function does not run for who lacks its permission", async () => {
    let runs = 0;
    const body = () => ++runs;
    const { host } = hostWith(body, {
      worker: { functions: { "uptime.add_check": body, "uptime.pause_all": body } },
    });
    const nobody = { permissions: ["ext.uptime.manage_slack"] };
    expect(await code(host.call("uptime.add_check", {}, nobody))).toBe("FORBIDDEN");
    expect(runs).toBe(0);
    // manage_monitoring is Deplo's own: nobody's role is checked here.
    expect(await host.call("uptime.pause_all", {}, nobody)).toBe(1);
  });

  test("an approved origin is reached, and approving one needs a click", async () => {
    const manifest = {
      ...exampleManifest(),
      profile: "hosting",
      permissions: [...exampleManifest().permissions, "net.fetch.approved", "destinations.approve"],
    };
    const body = async () => [
      await code(call("net.fetch", { url: "https://billing.example/hook" })),
      await code(call("net.fetch", { url: "https://billing.example:8443/hook" })),
      await code(
        call("destinations.approve", { op: "approve", origin: "https://billing.example" }),
      ),
      await code(call("destinations.approve", { op: "list" })),
    ];
    const approved = [
      { origin: "https://billing.example", private: false, approvedAt: "2026-12-25T00:00:00Z" },
    ];
    const { host, run } = hostWith(body, {
      manifest,
      worker: { functions: { "uptime.add_check": body }, schedules: { check: body } },
      answers: { "destinations.approve": approved, "net.fetch": { status: 200 } },
    });
    expect(await run()).toEqual(["ok", "FORBIDDEN", "ok", "ok"]);
    expect(await host.schedule("check")).toEqual(["ok", "FORBIDDEN", "BAD_INPUT", "ok"]);
    host.answers["destinations.approve"] = (i: { op: string }) => (i.op === "list" ? [] : approved);
    expect(await run()).toEqual(["FORBIDDEN", "FORBIDDEN", "ok", "ok"]);
    host.answers["destinations.approve"] = async (i: { op: string }) =>
      i.op === "list" ? approved : null;
    expect(await run()).toEqual(["ok", "FORBIDDEN", "ok", "ok"]);
    delete host.answers["destinations.approve"];
    expect(await run()).toEqual(["FORBIDDEN", "FORBIDDEN", "UNAVAILABLE", "UNAVAILABLE"]);
  });

  test("a declared host needs no approved origin, whatever the answers say", async () => {
    let asked = 0;
    const { host, run } = hostWith(
      async () => [
        await code(call("net.fetch", { url: "https://hooks.slack.com/x" })),
        await code(call("net.fetch", { url: "https://billing.example/x" })),
      ],
      {
        manifest: {
          ...exampleManifest(),
          profile: "hosting",
          permissions: [...exampleManifest().permissions, "net.fetch.approved"],
        },
        answers: {
          "destinations.approve": () => void asked++,
          "net.fetch": { status: 200 },
        },
      },
    );
    expect(await run()).toEqual(["ok", "FORBIDDEN"]);
    expect(asked).toBe(1);
    expect(host.calls).toHaveLength(2);
  });

  test("FakeHost.webhook resolves the answer of a sync webhook", async () => {
    const got: unknown[] = [];
    let answer: unknown = { status: 201, headers: { etag: "1" }, body: "{}" };
    const handler = (request: unknown) => {
      got.push(request);
      return answer;
    };
    const { host } = hostWith(() => null, {
      manifest: {
        ...exampleManifest(),
        profile: "hosting",
        webhooks: [
          { id: "billing", label: "Billing", sync: true, public: true },
          { id: "push", label: "Push" },
        ],
      },
      worker: { webhooks: { billing: handler, push: handler } },
    });
    expect(await host.webhook("billing", { method: "GET", path: "v1/ping" })).toEqual({
      status: 201,
      headers: { etag: "1" },
      body: "{}",
    });
    // Deplo gives neither to a webhook that is not public.
    expect(await host.webhook("push", { path: "x", ip: "192.0.2.1" })).toBeUndefined();
    const plain = { method: "POST", headers: {}, query: {}, body: "" };
    expect(got).toEqual([{ ...plain, method: "GET", path: "v1/ping", ip: null }, plain]);
    for (const bad of [null, { status: 200, headers: { location: "/" } }]) {
      answer = bad;
      expect(await code(host.webhook("billing"))).toBe("INTERNAL");
      expect(await code(host.webhook("push"))).toBe("ok");
    }
  });
});

test("fetchDestination matches an approved origin exactly", () => {
  const approved = ["https://billing.example:8443", "https://api.test"];
  const to = (url: string, permissions = ["net.fetch.approved", "net.fetch: api.test"]) =>
    fetchDestination(permissions, url, {}, approved);
  expect(to("https://billing.example:8443/hook?a=1")).toEqual({
    approved: "https://billing.example:8443",
  });
  expect(to("https://api.test/v1")).toEqual({ host: "api.test" });
  for (const url of [
    "https://billing.example/hook",
    "https://billing.example:8444/hook",
    "http://billing.example:8443/hook",
    "https://a.billing.example:8443/hook",
    "https://user:pass@billing.example:8443/hook",
  ])
    expect(to(url)).toBeNull();
  expect(to("https://billing.example:8443/hook", ["net.fetch: api.test"])).toBeNull();
  expect(fetchDestination(["net.fetch.approved"], "https://billing.example:8443/", {})).toBeNull();
});

test("a fetch reaches a declared host, or the exact origin a person set", () => {
  const permissions = ["net.fetch: api.test", "net.fetch.configurable: hook"];
  const settings = { hook: "https://chat.test:8443/services/x" };
  const to = (url: string) => fetchDestination(permissions, url, settings);
  expect(to("https://api.test/v1?q=1")).toEqual({ host: "api.test" });
  expect(to("https://chat.test:8443/other")).toEqual({ setting: "hook" });
  for (const url of [
    "http://api.test/",
    "https://api.test:444/",
    "https://sub.api.test/",
    "https://chat.test/services/x",
    "https://user:pass@api.test/",
    "https://api.test@evil.test/",
    "nonsense",
  ])
    expect(to(url)).toBeNull();
  expect(fetchDestination(permissions, "https://chat.test:8443/", {})).toBeNull();
});
