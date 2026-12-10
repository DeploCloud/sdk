import { expect, test } from "bun:test";
import type { HostOps } from "../src/serve/ops.js";
import { SHELL_JS } from "../src/serve/page.js";
import { front } from "../src/serve/server.js";
import { DeploError } from "../src/v1/errors.js";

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

// The engine's side the front needs: sessions in a table, and one sign-in link that works once.
function fakeOps(sessions = new Map<string, unknown>()) {
  const links = new Set(["lnk_ok"]);
  return {
    list: async () => [{ slug: "hosting" }],
    sessionGet: async (sid: string) => sessions.get(sid) ?? null,
    sessionPut: async (sid: string, s: unknown) => void sessions.set(sid, s),
    sessionDel: async (sid: string) => void sessions.delete(sid),
    async signInByLink(token: string) {
      if (!links.delete(token))
        throw new DeploError("NOT_FOUND", "this link is not valid or was used");
      return {
        id: "usr_c",
        name: "Bo",
        locale: "en",
        admin: false,
        teams: [{ id: "team_c", name: "Bo", rank: "member" }],
      };
    },
  } as unknown as HostOps;
}

function setup(ops = fakeOps()) {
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

test("a sign-in link opens a session on its team, once", async () => {
  const { req } = setup();
  const r = await req("GET", "/sso/lnk_ok");
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("/?team=team_c#/apps");
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] as string;
  expect(r.headers.get("set-cookie")).toContain("SameSite=Lax");
  expect(await (await req("GET", "/session", { cookie })).json()).toMatchObject({ id: "usr_c" });
  const again = await req("GET", "/sso/lnk_ok");
  expect(again.status).toBe(400);
  expect(await again.text()).toContain("This link is not valid or was used.");
});

test("a session outlives a restart of the front", async () => {
  const sessions = new Map<string, unknown>();
  const cookie = await setup(fakeOps(sessions)).signIn("tok_admin");
  const after = setup(fakeOps(sessions));
  expect(await (await after.req("GET", "/session", { cookie })).json()).toMatchObject({
    id: "usr_a",
  });
});
