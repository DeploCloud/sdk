import { createHmac, randomBytes } from "node:crypto";
import type { Fetch } from "../host/egress.js";
import { mintContext, readContext } from "../host/shell.js";
import type { Brand } from "../ui/index.js";
import { DeploError, HTTP_STATUS } from "../v1/errors.js";
import { isEvent } from "../v1/events.js";
import { isSlot } from "../v1/slots.js";
import { deploGraphql, shapes } from "./graphql.js";
import type { HostOps } from "./ops.js";
import { ACTIVATE_HTML, LINK_HTML, SHELL_HTML, SHELL_JS } from "./page.js";

export interface Person {
  id: string;
  name: string;
  locale: string;
  admin: boolean;
  teams: { id: string; name: string; rank: string }[];
}

const SHELL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const SESSION_TTL_MS = 12 * 3_600_000;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const fail = (e: unknown) => {
  const d = e instanceof DeploError ? e : DeploError.from(e);
  return json(HTTP_STATUS[d.code], { error: { code: d.code, message: d.message } });
};
const no = (code: ConstructorParameters<typeof DeploError>[0], m: string): never => {
  throw new DeploError(code, m);
};

export interface FrontOptions {
  ops: HostOps;
  deploUrl: string;
  publicUrl: string;
  secret: string;
  brand: Brand;
  fetch?: Fetch;
  // deplo-ext dev: one person, signed in, no Deplo to ask.
  devPerson?: Person;
}

// The Shell and the panel's routes in front of the Extension Host: what Deplo's own panel will do.
export function front(o: FrontOptions) {
  const { ops } = o;
  const ctxKey = createHmac("sha256", o.secret).update("shell-context").digest("base64url");
  const secure = o.publicUrl.startsWith("https:");

  // A person proves who they are with their own Deplo API token; Deplo answers, serve keeps only the answer.
  // Email and password go to Deplo's own sign-in once; the session it opens is closed at once.
  async function withPassword(email: string, password: string): Promise<Person> {
    const f = o.fetch ?? fetch;
    const r = await f(`${o.deploUrl}/api/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: o.deploUrl },
      body: JSON.stringify({
        query:
          "mutation($e: String!, $p: String!) { login(email: $e, password: $p) { requiresTwoFactor viewer { id } } }",
        variables: { e: email, p: password },
      }),
    });
    const j = (await r.json().catch(() => ({}))) as {
      data?: { login?: { requiresTwoFactor?: boolean; viewer?: { id: string } | null } | null };
    };
    if (j.data?.login?.requiresTwoFactor)
      no("FORBIDDEN", "this account uses two-factor: sign in with an API token instead");
    if (!j.data?.login?.viewer) no("FORBIDDEN", "Deplo did not accept this email and password");
    const cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const withCookie: Fetch = (u, init) =>
      f(u, {
        ...init,
        headers: { ...(init?.headers as Record<string, string>), cookie, origin: o.deploUrl },
      });
    try {
      return await signIn("", withCookie);
    } finally {
      await deploGraphql(o.deploUrl, "", withCookie)("mutation { logout }").catch(() => {});
    }
  }

  async function signIn(token: string, f = o.fetch): Promise<Person> {
    const either = shapes(deploGraphql(o.deploUrl, token, f));
    const d = await either<{
      me: {
        id: string;
        name: string | null;
        username: string | null;
        isInstanceAdmin: boolean | null;
        locale?: string | null;
      } | null;
      myTeams: { id: string; name: string | null; rank: string | null }[] | null;
    }>("me", [
      ["{ me { id name username isInstanceAdmin locale } myTeams { id name rank } }"],
      ["{ me { id name username isInstanceAdmin } myTeams { id name rank: role } }"],
    ]).catch(() => no("FORBIDDEN", "Deplo did not accept this token"));
    const me = d.me ?? no("FORBIDDEN", "Deplo did not accept this token");
    return {
      id: me.id,
      name: me.name || me.username || "Someone",
      locale: me.locale ?? "en",
      admin: !!me.isInstanceAdmin,
      teams: (d.myTeams ?? []).map((t) => ({
        id: t.id,
        name: t.name ?? t.id,
        rank: t.rank ?? "member",
      })),
    };
  }

  // A new session for this person; the cookie that carries it.
  async function open(p: Person, sameSite: "Strict" | "Lax" = "Strict") {
    const sid = randomBytes(24).toString("base64url");
    await ops.sessionPut(sid, { ...p, exp: Date.now() + SESSION_TTL_MS });
    return `ext_sid=${sid}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`;
  }

  async function person(req: Request): Promise<Person> {
    if (o.devPerson) return o.devPerson;
    const sid = /(?:^|;\s*)ext_sid=([\w-]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
    const s = sid ? ((await ops.sessionGet(sid)) as (Person & { exp: number }) | null) : null;
    if (s && s.exp > Date.now()) return s;
    const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (bearer) return signIn(bearer);
    return no("FORBIDDEN", "sign in first");
  }
  const admin = async (req: Request) => {
    const p = await person(req);
    if (!p.admin) no("FORBIDDEN", "this needs manage_extensions");
    return p;
  };
  const caller = (p: Person, teamId: string | null) => ({
    user: { id: p.id, name: p.name },
    teamId,
    locale: p.locale,
  });
  const member = (p: Person, teamId: string | null) => {
    if (teamId && !p.teams.some((t) => t.id === teamId))
      no("FORBIDDEN", "you are not in this team");
    return teamId;
  };
  const body = async <T>(req: Request): Promise<T> =>
    (await req.json().catch(() => no("BAD_INPUT", "the body is not JSON"))) as T;
  const bytes = async (req: Request) => Buffer.from(await req.arrayBuffer()).toString("base64");
  // The page's token: the Shell keeps it and renews it, the frame never sees it.
  const context = (p: Person, token: string) => {
    const c = readContext(ctxKey, token);
    if (c.userId !== p.id) no("FORBIDDEN", "this page was opened by someone else");
    return c;
  };

  async function route(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const m = req.method;
    const seg = path.split("/").filter(Boolean);

    if (seg[0] === "api" && seg[1] === "ext" && seg[2]) {
      const headers: Record<string, string> = {};
      for (const [k, v] of req.headers) headers[k] = v;
      const r = await ops.inbound(seg[2], {
        method: m,
        url: `/${seg.slice(3).join("/")}${url.search}`,
        headers,
        body: m === "GET" || m === "HEAD" ? null : await req.text(),
        ip,
      });
      return json(r.status, r.body ?? null, r.headers ?? {});
    }
    if (m === "GET" && path === "/")
      return new Response(SHELL_HTML(o.brand), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": SHELL_CSP,
        },
      });
    if (m === "GET" && path === "/shell.js")
      return new Response(SHELL_JS, {
        headers: { "content-type": "text/javascript", "cache-control": "no-cache" },
      });
    if (seg[0] === "ext" && seg[1] && seg[2] === "frame.html" && m === "GET") {
      const d = await ops.frame(seg[1]);
      return new Response(d.body, { headers: d.headers });
    }
    if (seg[0] === "ext" && seg[1] && m === "GET") {
      const a = await ops.asset(seg[1], seg.slice(2).join("/"));
      return new Response(Buffer.from(a.body, "base64"), { headers: a.headers });
    }
    if (seg[0] === "activate" && seg[1]) {
      const page = (msg: string, ok = false) =>
        new Response(ACTIVATE_HTML(o.brand, msg, ok, o.deploUrl), {
          status: ok || !msg ? 200 : 400,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": SHELL_CSP,
          },
        });
      if (m === "GET") return page("");
      const pw = new URLSearchParams(await req.text()).get("password") ?? "";
      return ops.activate(seg[1], pw).then(
        () => page("Your account is ready.", true),
        (e: DeploError) => page(e.message),
      );
    }
    if (path === "/session" && m === "POST") {
      const b = await body<{ token?: string; email?: string; password?: string }>(req);
      const p = o.devPerson
        ? o.devPerson
        : b.token
          ? await signIn(b.token)
          : await withPassword(b.email ?? "", b.password ?? "");
      return json(200, p, { "set-cookie": await open(p) });
    }
    // A sign-in link from users.sso_link: Lax, since the person arrives from another site.
    if (seg[0] === "sso" && seg[1] && m === "GET") {
      const html = (msg: string) =>
        new Response(LINK_HTML(o.brand, msg), {
          status: 400,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": SHELL_CSP,
          },
        });
      return ops.signInByLink(seg[1]).then(
        async (p) => {
          const person = p as Person;
          return new Response(null, {
            status: 302,
            headers: {
              location: `/?team=${encodeURIComponent(person.teams[0]?.id ?? "")}#/apps`,
              "set-cookie": await open(person, "Lax"),
            },
          });
        },
        (e: DeploError) => html(e.message),
      );
    }
    // Signed out is an answer, not an error: the Shell asks on every load.
    if (path === "/session" && m === "GET")
      return person(req).then(
        (p) => json(200, { ...p, brand: o.brand }),
        (e) => (e instanceof DeploError && e.code === "FORBIDDEN" ? json(200, null) : fail(e)),
      );
    if (path === "/session" && m === "DELETE") {
      const sid = /(?:^|;\s*)ext_sid=([\w-]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
      if (sid) await ops.sessionDel(sid);
      return json(200, { ok: true }, { "set-cookie": "ext_sid=; Path=/; Max-Age=0" });
    }

    if (seg[0] === "shell") {
      const p = await person(req);
      if (seg[1] === "nav" && m === "GET") {
        const teamId = member(p, url.searchParams.get("team"));
        const [inst, team] = await Promise.all([
          ops.nav("instance", p.id, null),
          teamId ? ops.nav("team", p.id, teamId) : null,
        ]);
        return json(200, {
          instance: inst.entries,
          team: team?.entries ?? [],
          landing: inst.landing,
        });
      }
      if (seg[1] === "open" && m === "POST") {
        const b = await body<{ slug: string; teamId: string | null }>(req);
        return json(200, {
          ctx: mintContext(ctxKey, {
            slug: b.slug,
            userId: p.id,
            teamId: member(p, b.teamId ?? null),
          }),
        });
      }
      if (seg[1] === "init" && m === "POST") {
        const b = await body<{
          ctx: string;
          path: string;
          theme: { scheme: "light" | "dark"; vars: Record<string, string> };
        }>(req);
        const c = context(p, b.ctx);
        return json(200, await ops.init(c.slug, b.path, caller(p, c.teamId), b.theme));
      }
      if (seg[1] === "call" && m === "POST") {
        const b = await body<{ ctx: string; fn: string; input: unknown }>(req);
        const c = context(p, b.ctx);
        return json(200, {
          value: (await ops.call(c.slug, b.fn, b.input ?? {}, caller(p, c.teamId))) ?? null,
        });
      }
      if (seg[1] === "destination" && m === "POST") {
        const b = await body<{ ctx: string; purpose: string; url: string }>(req);
        const c = context(p, b.ctx);
        if (!p.admin) no("FORBIDDEN", "an instance admin approves a new destination");
        return json(200, { id: await ops.destination(c.slug, b.purpose, b.url), url: b.url });
      }
      if (seg[1] === "slot" && m === "POST") {
        const b = await body<{ slot: string; teamId: string; appId?: string; serverId?: string }>(
          req,
        );
        if (!isSlot(b.slot)) no("NOT_FOUND", `no slot ${b.slot}`);
        const place = {
          teamId: member(p, b.teamId) as string,
          ...(b.appId ? { appId: b.appId } : {}),
          ...(b.serverId ? { serverId: b.serverId } : {}),
        };
        return json(200, await ops.slot(b.slot as never, place, caller(p, b.teamId)));
      }
      if (seg[1] === "apps" && m === "GET") {
        const teamId = member(p, url.searchParams.get("team")) ?? no("BAD_INPUT", "which team?");
        return json(200, await ops.apps(teamId));
      }
    }

    if (seg[0] === "admin") {
      await admin(req);
      const slug = seg[2];
      if (seg[1] === "extensions" && !slug) {
        if (m === "GET") return json(200, await ops.list());
        if (m === "POST") return json(200, await ops.install(await bytes(req)));
      }
      if (seg[1] === "extensions" && slug) {
        const what = seg[3];
        if (!what && m === "DELETE")
          return json(200, await ops.uninstall(slug).then(() => ({ ok: true })));
        if (what === "update" && m === "POST") return json(200, await ops.update(await bytes(req)));
        if (what === "confirm" && m === "POST") return json(200, await ops.confirm(slug));
        if (what === "settings" && m === "GET") return json(200, await ops.settings(slug));
        if (what === "settings" && m === "PUT")
          return json(
            200,
            await ops.writeSettings(slug, await body(req)).then(() => ({ ok: true })),
          );
        if (what === "teams" && m === "PUT")
          return json(
            200,
            await ops.setTeams(slug, (await body<{ teams: "all" | string[] }>(req)).teams),
          );
        if (what === "breaker" && m === "GET") return json(200, await ops.breaker(slug));
        if (what === "breaker" && m === "POST")
          return json(200, await ops.resetBreaker(slug).then(() => ({ ok: true })));
      }
      if (seg[1] === "runs" && m === "GET")
        return json(
          200,
          seg[2]
            ? await ops.decisions(seg[2])
            : await ops.runs(
                url.searchParams.get("slug") ?? undefined,
                Number(url.searchParams.get("limit") ?? 50),
              ),
        );
      if (seg[1] === "events" && m === "POST") {
        const b = await body<{ event: string; payload: unknown }>(req);
        if (!isEvent(b.event)) no("NOT_FOUND", `no event ${b.event}`);
        return json(200, await ops.emit(b.event as never, b.payload));
      }
      if (seg[1] === "outbox" && m === "GET") return json(200, await ops.outbox());
      if (seg[1] === "tick" && m === "POST") return json(200, await ops.tick());
    }
    return json(404, { error: { code: "NOT_FOUND", message: `no route ${m} ${path}` } });
  }

  return (req: Request, ip: string) => route(req, ip).catch(fail);
}
