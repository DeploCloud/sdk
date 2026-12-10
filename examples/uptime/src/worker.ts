import { DeploError, defineWorker, deplo, type FunctionContext, format } from "@deplocloud/sdk";

export type Status = "pending" | "up" | "down";
export type Check = {
  id: string;
  team_id: string;
  app_id: string;
  app_name: string;
  url: string;
  status: Status;
  fails: number;
  last_ms: number | null;
  last_code: number | null;
  last_at: string | null;
  created_by: string;
  created_at: string;
};
type Result = {
  id: string;
  check_id: string;
  ok: boolean;
  ms: number;
  at: string;
};
type Incident = {
  id: string;
  team_id: string;
  app_id: string;
  source: string;
  detail: string;
  at: string;
};

const checks = deplo.db.table<Check>("checks");
const results = deplo.db.table<Result>("results");
const incidents = deplo.db.table<Incident>("incidents");

// Three misses in a row, so one slow answer is not an outage.
const DOWN_AFTER = 3;
const DAY = 86_400_000;
const KEEP_MS = 7 * DAY;

const no = (code: "BAD_INPUT" | "NOT_FOUND", m: string): never => {
  throw new DeploError(code, m);
};
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const id = async (p: string) => `${p}_${await deplo.crypto.random(9)}`;
const teamOf = (ctx: FunctionContext) =>
  ctx.teamId ?? no("BAD_INPUT", "Open Uptime inside a team.");
const field = (ctx: FunctionContext, k: string) => {
  const v = (ctx.input as Record<string, unknown> | null)?.[k];
  return typeof v === "string" && v ? v : no("BAD_INPUT", `${k} is required`);
};

async function alert(c: Check, key: "alert.down" | "alert.up", detail: string, locale: string) {
  const { alertWebhook } = await deplo.settings();
  if (!alertWebhook) return;
  const text = format((await deplo.messages(locale))[key] ?? key, {
    app: c.app_name,
    url: c.url,
    detail,
  });
  await deplo
    .fetch({
      url: alertWebhook,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      timeoutMs: 5000,
    })
    .catch(() => {});
}

// One request; an answer under 500 is up, since a login page or a redirect is the app answering.
export async function probe(c: Check, locale: string): Promise<Check> {
  const t0 = Date.now();
  let code: number | null = null;
  let detail: string;
  try {
    code = (await deplo.fetch({ url: c.url, method: "GET", timeoutMs: 8000 })).status;
    detail = `HTTP ${code}`;
  } catch (e) {
    detail = DeploError.from(e).message;
  }
  const ok = code !== null && code < 500;
  const ms = Date.now() - t0;
  const fails = ok ? 0 : c.fails + 1;
  const status: Status = ok ? "up" : fails >= DOWN_AFTER ? "down" : c.status;
  const at = iso();
  await deplo.db.batch([
    {
      op: "update",
      table: "checks",
      where: { id: c.id },
      set: { status, fails, last_ms: ms, last_code: code, last_at: at },
    },
    { op: "insert", table: "results", rows: [{ id: await id("res"), check_id: c.id, ok, ms, at }] },
    {
      op: "delete",
      table: "results",
      where: { check_id: c.id, at: { lt: iso(Date.now() - KEEP_MS) } },
    },
  ]);
  // Only into or out of down: the first answer of a new check is not news.
  if (status !== c.status && (status === "down" || c.status === "down")) {
    await incidents.insert({
      id: await id("inc"),
      team_id: c.team_id,
      app_id: c.app_id,
      source: "uptime",
      detail: status === "down" ? detail : "answers again",
      at,
    });
    await alert(c, status === "down" ? "alert.down" : "alert.up", detail, locale);
  }
  return { ...c, status, fails, last_ms: ms, last_code: code, last_at: at };
}

async function uptime24h(checkId: string) {
  const rows = await results.select({
    where: { check_id: checkId, at: { gte: iso(Date.now() - DAY) } },
  });
  return rows.length
    ? Math.round((rows.filter((r) => r.ok).length / rows.length) * 1000) / 10
    : null;
}

async function checkFor(teamId: string, appId: string) {
  return checks.first({ team_id: teamId, app_id: appId });
}

export default defineWorker({
  onSchedule: {
    check: async (ctx) => {
      // ponytail: every check every minute in one run; spread over runs past a few hundred.
      const all = await checks.select({ limit: 200 });
      for (const c of all) await probe(c, ctx.locale);
      return { checked: all.length };
    },
  },
  onEvent: {
    // Deplo's own view of the app, beside what the checks see.
    "app.down": async ({ payload }) => {
      const p = payload as { teamId: string; appId: string; since: string };
      await incidents.insert({
        id: await id("inc"),
        team_id: p.teamId,
        app_id: p.appId,
        source: "deplo",
        detail: "Deplo saw the app stop",
        at: p.since,
      });
    },
    "app.up": async ({ payload }) => {
      const p = payload as { teamId: string; appId: string; downForMs: number };
      await incidents.insert({
        id: await id("inc"),
        team_id: p.teamId,
        app_id: p.appId,
        source: "deplo",
        detail: `back after ${Math.round(p.downForMs / 1000)} s`,
        at: iso(),
      });
    },
  },
  slots: {
    "app.sidebar": async (ctx) => {
      const c = ctx.appId ? await checkFor(ctx.teamId, ctx.appId) : null;
      if (!c) return { kind: "badges", items: [{ label: "Not checked", tone: "neutral" }] };
      const pct = await uptime24h(c.id);
      const tone = c.status === "down" ? "bad" : c.status === "up" ? "good" : "neutral";
      const hint = c.last_at ? `Last check ${c.last_at}: ${c.last_ms} ms` : "Not checked yet";
      return {
        kind: "badges",
        items: [
          pct === null
            ? { label: "Waiting for the first check", tone, hint }
            : { label: "Last 24 h", value: `${pct}%`, tone, hint },
        ],
      };
    },
    "app.actions": async (ctx) => {
      const c = ctx.appId ? await checkFor(ctx.teamId, ctx.appId) : null;
      return {
        kind: "actions",
        items: c ? [{ function: "uptime.check_now", label: "Check now" }] : [],
      };
    },
  },
  functions: {
    "uptime.list": async (ctx) => {
      const teamId = teamOf(ctx);
      const rows = await checks.select({
        where: { team_id: teamId },
        orderBy: [["app_name", "asc"]],
      });
      return {
        checks: await Promise.all(rows.map(async (c) => ({ ...c, uptime: await uptime24h(c.id) }))),
        incidents: await incidents.select({
          where: { team_id: teamId },
          orderBy: [["at", "desc"]],
          limit: 10,
        }),
      };
    },
    "uptime.apps": async (ctx) => {
      const teamId = teamOf(ctx);
      const have = new Set(
        (await checks.select({ where: { team_id: teamId } })).map((c) => c.app_id),
      );
      return (await deplo.apps.list({}))
        .filter((a) => a.url && !have.has(a.id))
        .map((a) => ({ id: a.id, name: a.name, url: a.url }));
    },
    // The page asked the person to approve the address first; the first probe runs now.
    "uptime.add": async (ctx) => {
      const teamId = teamOf(ctx);
      const appId = field(ctx, "appId");
      const url = field(ctx, "url");
      if (!/^https:\/\/[^\s/]+/.test(url)) no("BAD_INPUT", "Use the app's https address.");
      if (await checkFor(teamId, appId)) no("BAD_INPUT", "This app has a check already.");
      const c: Check = {
        id: await id("chk"),
        team_id: teamId,
        app_id: appId,
        app_name: field(ctx, "name"),
        url,
        status: "pending",
        fails: 0,
        last_ms: null,
        last_code: null,
        last_at: null,
        created_by: ctx.user.id,
        created_at: iso(),
      };
      await checks.insert(c);
      return probe(c, ctx.locale);
    },
    "uptime.remove": async (ctx) => {
      const c =
        (await checks.first({ id: field(ctx, "id"), team_id: teamOf(ctx) })) ??
        no("NOT_FOUND", "No such check.");
      await deplo.db.batch([
        { op: "delete", table: "results", where: { check_id: c.id } },
        { op: "delete", table: "checks", where: { id: c.id } },
      ]);
      return { removed: true };
    },
    "uptime.check_now": async (ctx) => {
      const c =
        (await checkFor(teamOf(ctx), field(ctx, "appId"))) ??
        no("NOT_FOUND", "This app has no check.");
      return probe(c, ctx.locale);
    },
    "uptime.restart": async (ctx) => deplo.apps.restart({ appId: field(ctx, "appId") }),
  },
});
