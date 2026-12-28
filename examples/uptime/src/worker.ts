import type {
  FetchResponse,
  HostCallInput,
  StorageDeleteInput,
  StorageInsertInput,
  StorageSelectInput,
  StorageUpdateInput,
} from "@deplocloud/sdk/manifest";

declare global {
  var __deplo: { call(action: string, input: object): Promise<unknown> };
}

type AppStatus = "running" | "stopped" | "deploying" | "busy" | "error";
interface App {
  id: string;
  teamId: string;
  name: string;
  url: string | null;
  status: AppStatus;
}

/** Why an app is down: stopped, in error, or the text it must not write is in its log. */
export type Reason = "stopped" | "error" | "log";
export type State = "unknown" | "up" | "down";

type CheckRow = {
  app_id: string;
  team_id: string;
  log_text: string | null;
  restart: boolean;
  state: State;
  reason: Reason | null;
  /** Failed checks in a row. */
  fails: number;
  since: string;
  /** The last state Slack was told, so an alert that failed is sent again. */
  announced: State;
  /** What the badge on the app shows, so it is written only when it changes. */
  badge: State | "paused";
};
type TeamRow = {
  team_id: string;
  paused: boolean;
  channel: string | null;
  slack_error: string | null;
};
type IncidentRow = {
  id: string;
  app_id: string;
  team_id: string;
  reason: Reason;
  started_at: string;
  ended_at: string | null;
};

export interface Overview {
  paused: boolean;
  channel: string | null;
  slackError: string | null;
  checks: {
    appId: string;
    name: string;
    url: string | null;
    state: State;
    reason: Reason | null;
    since: string;
    logText: string | null;
    restart: boolean;
  }[];
  /** The apps with no check yet. */
  apps: { id: string; name: string }[];
  incidents: { name: string; reason: Reason; startedAt: string; endedAt: string | null }[];
}

// One failed check can be a deploy between two states: the second in a row is an outage.
const FAILS_TO_DOWN = 2;
const LOG_LINES = 100;
const KEEP_INCIDENTS_MS = 90 * 24 * 3600_000;
// Deplo stops a run at 100 calls and 10 seconds: a run ends before both, and the next goes on from there.
const MAX_CALLS = 80;
const MAX_MS = 6_000;

const call = (action: string, input: object) => globalThis.__deplo.call(action, input);
const select = <T>(input: StorageSelectInput) => call("storage.select", input) as Promise<T[]>;
const insert = (input: StorageInsertInput) => call("storage.insert", input);
const update = (input: StorageUpdateInput) =>
  call("storage.update", input) as Promise<{ count: number }>;
const remove = (input: StorageDeleteInput) => call("storage.delete", input);
const badge = async (appId: string, shown: CheckRow["badge"] | null) => {
  const tone = { unknown: "neutral", paused: "neutral", up: "success", down: "error" } as const;
  // Beside the app's name only what asks for a look: an app that is up needs no word there.
  await call("ui.slot", {
    slot: "app.badge",
    appId,
    badge: shown === "down" ? { label: "ui.state.down", tone: "error" } : null,
  } satisfies HostCallInput<"ui.slot">);
  return call("ui.slot", {
    slot: "app.sidebar",
    appId,
    badge: shown && { label: `ui.state.${shown}`, tone: tone[shown] },
  } satisfies HostCallInput<"ui.slot">);
};

/** Every app: the person's, on a click, or those of every team, on the schedule. */
async function allApps(): Promise<App[]> {
  const apps: App[] = [];
  const limit = 200;
  for (;;) {
    const page = (await call("apps.list", { limit, offset: apps.length })) as App[];
    apps.push(...page);
    if (page.length < limit) return apps;
  }
}

/** The team of the click; none while the person sees no app. */
async function teamOf(): Promise<string | undefined> {
  return ((await call("apps.list", { limit: 1 })) as App[])[0]?.teamId;
}

/** False when there is no team to save it for. */
async function saveTeam(set: Partial<Omit<TeamRow, "team_id">>, team_id?: string) {
  const id = team_id ?? (await teamOf());
  if (!id) return false;
  const { count } = await update({ table: "teams", where: { team_id: id }, set });
  if (!count) await insert({ table: "teams", rows: [{ team_id: id, ...set }] });
  return true;
}

async function overview(): Promise<Overview> {
  const apps = await allApps();
  const names = new Map(apps.map((a) => [a.id, a]));
  const where = { team_id: apps[0]?.teamId ?? "" };
  const [team] = await select<TeamRow>({ table: "teams", where });
  const checks = await select<CheckRow>({ table: "checks", where });
  const incidents = await select<IncidentRow>({
    table: "incidents",
    where,
    orderBy: [{ column: "started_at", direction: "desc" }],
    limit: 200,
  });
  const checked = new Set(checks.map((c) => c.app_id));
  return {
    paused: team?.paused ?? false,
    channel: team?.channel ?? null,
    slackError: team?.slack_error ?? null,
    // The storage holds the whole team's checks: a person sees those of the apps they reach.
    checks: checks
      .flatMap((c) => {
        const app = names.get(c.app_id);
        if (!app) return [];
        const { state, reason, since, restart } = c;
        const { id: appId, name, url } = app;
        return [{ appId, name, url, state, reason, since, restart, logText: c.log_text }];
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    apps: apps.filter((a) => !checked.has(a.id)).map(({ id, name }) => ({ id, name })),
    incidents: incidents
      .flatMap((i) => {
        const name = names.get(i.app_id)?.name;
        return name
          ? [{ name, reason: i.reason, startedAt: i.started_at, endedAt: i.ended_at }]
          : [];
      })
      .slice(0, 20),
  };
}

/** Adds a check or changes one: an option left out keeps its value, as from the button on an app. */
async function addCheck(input: { appId: string; logText?: string; restart?: boolean }) {
  const { appId, logText, restart } = input;
  const where = { app_id: appId };
  const [row] = await select<CheckRow>({ table: "checks", where });
  const set = {
    log_text:
      typeof logText === "string" ? logText.trim().slice(0, 200) || null : (row?.log_text ?? null),
    restart: restart ?? row?.restart ?? false,
  };
  if (row) await update({ table: "checks", where, set });
  else {
    const team_id = await teamOf();
    if (!team_id) return;
    await insert({ table: "checks", rows: [{ ...where, team_id, ...set }] });
    await badge(appId, "unknown");
  }
  await call("ui.toast", { message: "ui.added", kind: "success" });
}

async function removeCheck({ appId }: { appId: string }) {
  await forget(appId);
  await badge(appId, null);
}

async function forget(appId: string) {
  await remove({ table: "checks", where: { app_id: appId } });
  await remove({ table: "incidents", where: { app_id: appId } });
}

async function logHas(appId: string, text: string): Promise<boolean> {
  const { lines } = (await call("logs.read", { appId, lines: LOG_LINES })) as { lines: string[] };
  return lines.some((l) => l.includes(text));
}

const REASONS: Record<Reason, string> = {
  stopped: "it is stopped",
  error: "it is in error",
  log: "its log has the text you watch for",
};
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One message a team, whatever changed: the error to show on the page, or null. */
async function alert(webhook: string, channel: string | null, lines: string[]) {
  try {
    const res = (await call("net.fetch", {
      url: webhook,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: lines.join("\n"), ...(channel ? { channel } : {}) }),
    })) as FetchResponse;
    return res.status < 300 ? null : `${res.status} ${res.body.slice(0, 100)}`.trim();
  } catch (e) {
    return (e as Error).message.slice(0, 200);
  }
}

/** Every minute: reads each app's state, then tells the storage, Slack and the badge what changed. */
async function check() {
  const started = Date.now();
  const checks = await select<CheckRow>({
    table: "checks",
    orderBy: [{ column: "app_id" }],
  });
  if (!checks.length) return;
  const teams = new Map(
    (await select<TeamRow>({ table: "teams" })).map((t) => [t.team_id, t] as const),
  );
  const apps = new Map((await allApps()).map((a) => [a.id, a]));
  // Starts after the app the last run ended on, so a long list is covered over some minutes.
  const last = (await call("storage.read", { key: "last" })) as string | null;
  const from = checks.findIndex((c) => c.app_id > (last ?? ""));
  const turn = from > 0 ? [...checks.slice(from), ...checks.slice(0, from)] : checks;

  const changed: { row: CheckRow; set: Partial<CheckRow>; app: App; restart: boolean }[] = [];
  // What a change costs at most: its row, its incident, its badge, its restart.
  let calls = 6 + Math.ceil(apps.size / 200);
  let reached = "";
  for (const row of turn) {
    if (calls > MAX_CALLS || Date.now() - started > MAX_MS) break;
    reached = row.app_id;
    const app = apps.get(row.app_id);
    if (!app) {
      await forget(row.app_id);
      calls += 2;
      continue;
    }
    const paused = teams.get(row.team_id)?.paused ?? false;
    const set: Partial<CheckRow> = {};
    let restart = false;
    // A deploy or a restart under way is neither up nor down.
    if (!paused && app.status !== "deploying" && app.status !== "busy") {
      let reason: Reason | null = app.status === "running" ? null : app.status;
      if (!reason && row.log_text) {
        calls++;
        const found = await logHas(app.id, row.log_text).catch((e: Error) => {
          console.error(`${app.name}: its log could not be read: ${e.message}`);
          return row.reason === "log";
        });
        if (found) reason = "log";
      }
      const fails = reason ? Math.min(row.fails + 1, FAILS_TO_DOWN) : 0;
      if (fails !== row.fails) set.fails = fails;
      const state = !reason ? "up" : fails < FAILS_TO_DOWN ? row.state : "down";
      if (state !== row.state) {
        Object.assign(set, { state, reason, since: new Date().toISOString() });
        // Someone stopped it on purpose: only what failed by itself is restarted, once an outage.
        restart = state === "down" && row.restart && reason !== "stopped";
      }
    }
    const shown = paused ? "paused" : (set.state ?? row.state);
    if (shown !== row.badge) set.badge = shown;
    const state = set.state ?? row.state;
    const untold = !paused && state !== "unknown" && state !== row.announced;
    if (Object.keys(set).length || untold) {
      changed.push({ row, set, app, restart });
      calls += 4;
    }
  }
  if (reached !== last) await call("storage.write", { key: "last", value: reached });

  await announce(changed, teams);
  for (const { row, set, app, restart } of changed) {
    const where = { app_id: row.app_id };
    if (Object.keys(set).length) await update({ table: "checks", where, set });
    if (set.state === "down")
      await insert({
        table: "incidents",
        rows: [
          {
            id: `${row.app_id}-${Date.now().toString(36)}`,
            app_id: row.app_id,
            team_id: row.team_id,
            reason: set.reason as Reason,
          },
        ],
      });
    else if (set.state === "up")
      await update({
        table: "incidents",
        where: { ...where, ended_at: null },
        set: { ended_at: new Date().toISOString() },
      });
    if (set.badge) await badge(row.app_id, set.badge);
    if (restart)
      await call("apps.restart", { appId: row.app_id }).catch((e: Error) =>
        console.error(`${app.name} could not be restarted: ${e.message}`),
      );
  }
  const old = new Date(Date.now() - KEEP_INCIDENTS_MS).toISOString();
  await remove({ table: "incidents", where: { ended_at: { lt: old } } });
}

/** Tells each team's channel what changed, and marks it told in `set`. */
async function announce(
  changed: { row: CheckRow; set: Partial<CheckRow>; app: App }[],
  teams: Map<string, TeamRow>,
) {
  const news = changed.filter(({ row, set }) => {
    const state = set.state ?? row.state;
    // The first "up" of a new check is no news.
    return state !== "unknown" && state !== row.announced && !teams.get(row.team_id)?.paused;
  });
  if (!news.length) return;
  const webhook = (await call("settings.read", { name: "slackWebhook" })) as string | null;
  for (const teamId of new Set(news.map((n) => n.row.team_id))) {
    const team = teams.get(teamId);
    const mine = news.filter((n) => n.row.team_id === teamId);
    const lines = mine.map(({ row, set, app }) => {
      const name = app.url ? `<${app.url}|${escaped(app.name)}>` : escaped(app.name);
      const reason = set.reason ?? row.reason;
      return (set.state ?? row.state) === "down"
        ? `:red_circle: ${name} is down${reason ? `: ${REASONS[reason]}` : ""}.`
        : `:large_green_circle: ${name} is up again.`;
    });
    const error = webhook ? await alert(webhook, team?.channel ?? null, lines) : null;
    if (error) console.error(`Slack did not take the alert: ${error}`);
    else for (const { row, set } of mine) set.announced = set.state ?? row.state;
    if (error !== (team?.slack_error ?? null)) await saveTeam({ slack_error: error }, teamId);
  }
}

export const functions = {
  "uptime.overview": overview,
  "uptime.add_check": addCheck,
  "uptime.remove_check": removeCheck,
  /** False when it is no channel name: an exception would count against the extension. */
  "uptime.set_channel": async ({ channel }: { channel?: string }) => {
    const name = typeof channel === "string" ? channel.trim() : "";
    if (name && !/^#?[\p{L}\p{N}._-]{1,80}$/u.test(name)) return false;
    return saveTeam({ channel: name ? `#${name.replace(/^#/, "")}` : null });
  },
  "uptime.pause_all": ({ paused }: { paused?: boolean }) => saveTeam({ paused: paused === true }),
};
export const schedules = { check };
