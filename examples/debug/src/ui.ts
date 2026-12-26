import { DeploError, defineUI, type UI } from "@deplocloud/sdk/ui";
import type { Check, Report, State } from "./worker.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

// A report still to be made: its lines, and the round of a check on it.
const DRAWING = `<svg width="126" height="118" viewBox="0 0 84 78" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true">
  <rect x="3" y="7" width="58" height="68" rx="7" stroke-dasharray="3 4"/>
  <path d="M29 26h21M29 41h17M29 56h21" stroke-dasharray="3 4"/>
  <path d="m13 26 3 3 5-6m-8 18 3 3 5-6"/><circle cx="17" cy="56" r="3.5" stroke-dasharray="3 4"/>
  <circle cx="64" cy="17" r="14" fill="var(--background)"/><path d="m60.5 11.5 8.5 5.5-8.5 5.5z" stroke-linejoin="round"/>
</svg>`;

const STATES: State[] = ["ok", "skipped", "unavailable", "error"];
// A report saved by 0.3.0 has ok instead of state.
const stateOf = (c: Check & { ok?: boolean }): State => c.state ?? (c.ok ? "ok" : "error");

function mount(ui: UI) {
  const { t } = ui;
  const run = el("button", t("ui.run"), "primary");
  const refresh = el("button", t("ui.refresh"));
  const toolbar = el("div", "", "toolbar");
  toolbar.append(run, refresh);
  const status = el("p", "", "status");
  status.setAttribute("role", "status");
  const counts = el("ul", "", "counts");
  const body = el("div");
  document.body.append(
    el("h1", t("pages./.title")),
    el("p", t("ui.intro"), "muted"),
    toolbar,
    counts,
    status,
    body,
  );

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle("failed", error);
  };

  function render(report: Report | null) {
    body.replaceChildren();
    counts.replaceChildren();
    if (!report) {
      say("");
      const empty = el("div", "", "empty");
      empty.innerHTML = DRAWING;
      empty.append(el("p", t("ui.empty")));
      body.append(empty);
      return;
    }
    for (const s of STATES) {
      const item = el("li", "", s);
      item.append(
        el("strong", String(report.checks.filter((c) => stateOf(c) === s).length)),
        ` ${t(`ui.result.${s}`)}`,
      );
      counts.append(item);
    }
    const trigger = t(`ui.trigger.${report.trigger}`);
    say(
      report.finishedAt
        ? t("ui.status", {
            trigger,
            finishedAt: new Date(report.finishedAt).toLocaleString(ui.lang),
          })
        : t("ui.open", { trigger }),
    );
    const table = el("table");
    const head = table.createTHead().insertRow();
    for (const h of ["action", "result", "detail"]) head.append(el("th", t(`ui.column.${h}`)));
    const rows = table.createTBody();
    for (const c of report.checks) {
      const row = rows.insertRow();
      row.insertCell().append(el("code", c.action));
      const state = stateOf(c);
      row.insertCell().append(el("span", t(`ui.result.${state}`), state));
      row.insertCell().append(el("code", c.value ?? c.error ?? "", "detail"));
    }
    const scroll = el("div", "", "table-scroll");
    scroll.append(table);
    body.append(scroll);
  }

  async function load(busy: string, failed: string, work: () => Promise<void>) {
    run.disabled = refresh.disabled = true;
    say(t(busy));
    try {
      await work();
    } catch (e) {
      const code = e instanceof DeploError ? e.code : "INTERNAL";
      say(t(failed, { reason: t(`ui.errors.${code}`) }), true);
    } finally {
      run.disabled = refresh.disabled = false;
    }
  }

  const loadReport = () =>
    load("ui.loading", "ui.failed", async () => render(await ui.call("debug.report")));
  // One stage a call, each inside the worker's 10 seconds; the report grows in between.
  run.onclick = () =>
    load("ui.running", "ui.runFailed", async () => {
      let report = await ui.call<Report>("debug.run", { fresh: true });
      render(report);
      while (!report.finishedAt) {
        report = await ui.call<Report>("debug.run", { fresh: false });
        render(report);
      }
    });
  refresh.onclick = loadReport;
  loadReport();
}

// Outside Deplo there are no messages to translate with: the SDK's own reason is all there is.
defineUI().then(mount, (e: Error) => document.body.append(el("p", e.message, "status failed")));
