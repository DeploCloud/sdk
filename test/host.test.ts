import { describe, expect, test } from "bun:test";
import { fetchDestination } from "../src/manifest/index.js";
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
