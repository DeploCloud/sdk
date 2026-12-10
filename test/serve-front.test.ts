import { expect, test } from "bun:test";
import type { HostOps } from "../src/serve/ops.js";
import { SHELL_JS } from "../src/serve/page.js";
import { front } from "../src/serve/server.js";

const DEPLO = "https://deplo.acme.com";
const people: Record<string, { id: string; admin: boolean }> = {
  tok_admin: { id: "usr_a", admin: true },
  tok_cust: { id: "usr_c", admin: false },
};

// Deplo's `me` as each token would see it.
const fakeDeplo = async (_url: string | URL | Request, init?: RequestInit) => {
  const token = String(new Headers(init?.headers).get("authorization")).replace("Bearer ", "");
  const p = people[token];
  const me = p
    ? { id: p.id, name: "Ada", username: null, isInstanceAdmin: p.admin, locale: "it" }
    : null;
  return Response.json({
    data: { me, myTeams: p ? [{ id: "team_a", name: "Acme", rank: "owner" }] : [] },
  });
};

function setup() {
  const ops = { list: async () => [{ slug: "hosting" }] } as unknown as HostOps;
  const handle = front({
    ops,
    deploUrl: DEPLO,
    publicUrl: "https://ext.acme.com",
    secret: "front-test-secret-0123",
    brand: { name: "Acme Cloud", logoUrl: null },
    fetch: fakeDeplo as never,
  });
  const req = (method: string, path: string, init: { body?: unknown; cookie?: string } = {}) =>
    handle(
      new Request(`https://ext.acme.com${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(init.cookie ? { cookie: init.cookie } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      }),
      "203.0.113.9",
    );
  const signIn = async (token: string) => {
    const r = await req("POST", "/session", { body: { token } });
    return (r.headers.get("set-cookie") ?? "").split(";")[0] as string;
  };
  return { req, signIn };
}

test("the Shell script parses", () => {
  const AsyncFunction = (async () => {}).constructor as new (src: string) => unknown;
  expect(() => new AsyncFunction(SHELL_JS)).not.toThrow();
});

test("the Shell page carries its CSP and frames nothing from outside", async () => {
  const r = await setup().req("GET", "/");
  expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(await r.text()).toContain("Acme Cloud");
});

test("a session is a strict, http-only cookie; a bad token opens none", async () => {
  const { req } = setup();
  const ok = await req("POST", "/session", { body: { token: "tok_cust" } });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict; .*Secure$/);
  const bad = await req("POST", "/session", { body: { token: "tok_nobody" } });
  expect(bad.status).toBe(403);
  expect(bad.headers.get("set-cookie")).toBeNull();
});

test("instance pages answer only an instance admin", async () => {
  const { req, signIn } = setup();
  expect((await req("GET", "/admin/extensions")).status).toBe(403);
  expect((await req("GET", "/admin/extensions", { cookie: await signIn("tok_cust") })).status).toBe(
    403,
  );
  const r = await req("GET", "/admin/extensions", { cookie: await signIn("tok_admin") });
  expect(await r.json()).toEqual([{ slug: "hosting" }]);
});

test("signing out ends the session", async () => {
  const { req, signIn } = setup();
  const cookie = await signIn("tok_admin");
  expect((await req("GET", "/session", { cookie })).status).toBe(200);
  await req("DELETE", "/session", { cookie });
  expect(await (await req("GET", "/session", { cookie })).json()).toBeNull();
  expect((await req("GET", "/admin/extensions", { cookie })).status).toBe(403);
});
