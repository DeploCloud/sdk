import { expect, test } from "bun:test";
import { createClient } from "../src/v1/client.js";
import { DeploError } from "../src/v1/errors.js";

test("typed actions go through the transport by name", async () => {
  const calls: unknown[] = [];
  const deplo = createClient(async (action, input) => {
    calls.push([action, input]);
    return { accepted: true };
  });
  expect(await deplo.apps.restart({ appId: "a1" })).toEqual({ accepted: true });
  expect(calls).toEqual([["apps.restart", { appId: "a1" }]]);
});

test("a host rejection becomes a DeploError with a known code", async () => {
  const deny = createClient(async () => Promise.reject({ code: "FORBIDDEN", message: "no" }));
  const err = await deny.apps.list({}).catch((e) => e);
  expect(err).toBeInstanceOf(DeploError);
  expect(err.code).toBe("FORBIDDEN");
  const odd = createClient(async () => Promise.reject({ code: "WHAT" }));
  expect((await odd.call("apps.list").catch((e) => e)).code).toBe("INTERNAL");
});
