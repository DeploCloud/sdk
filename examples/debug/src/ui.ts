import { DeploError, defineUI, type UI } from "@deplocloud/sdk/ui";
import type { Check, Report, State } from "./worker.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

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
      body.append(el("p", t("ui.empty"), "empty"));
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
    say(
      t("ui.status", {
        trigger: t(`ui.trigger.${report.trigger}`),
        finishedAt: new Date(report.finishedAt).toLocaleString(ui.lang),
      }),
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

  async function load(fn: string, busy: string, failed: string) {
    run.disabled = refresh.disabled = true;
    say(t(busy));
    try {
      render(await ui.call<Report | null>(fn));
    } catch (e) {
      const code = e instanceof DeploError ? e.code : "INTERNAL";
      say(t(failed, { reason: t(`ui.errors.${code}`) }), true);
    } finally {
      run.disabled = refresh.disabled = false;
    }
  }

  const loadReport = () => load("debug.report", "ui.loading", "ui.failed");
  run.onclick = () => load("debug.run", "ui.running", "ui.runFailed");
  refresh.onclick = loadReport;
  loadReport();
}

// Outside Deplo there are no messages to translate with: the SDK's own reason is all there is.
defineUI().then(mount, (e: Error) => document.body.append(el("p", e.message, "status failed")));
