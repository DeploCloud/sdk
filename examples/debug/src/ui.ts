import { DeploError, defineUI, type UI } from "@deplocloud/sdk/ui";
import type { Report } from "./worker.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

function mount(ui: UI) {
  const { t } = ui;
  const run = el("button", t("ui.run"), "primary");
  const refresh = el("button", t("ui.refresh"));
  const toolbar = el("div", "", "toolbar");
  toolbar.append(run, refresh);
  const status = el("p", "", "status");
  status.setAttribute("role", "status");
  const body = el("div");
  document.body.append(
    el("h1", t("pages./.title")),
    el("p", t("ui.intro"), "muted"),
    toolbar,
    status,
    body,
  );

  const say = (text: string, error = false) => {
    status.textContent = text;
    status.classList.toggle("failed", error);
  };

  function render(report: Report | null) {
    body.replaceChildren();
    if (!report) {
      say("");
      body.append(el("p", t("ui.empty"), "empty"));
      return;
    }
    const failed = report.checks.filter((c) => !c.ok).length;
    say(
      t("ui.status", {
        ok: report.checks.length - failed,
        error: failed,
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
      const result = c.ok ? "ok" : "error";
      row.insertCell().append(el("span", t(`ui.result.${result}`), result));
      row.insertCell().append(el("code", (c.ok ? c.value : c.error) ?? "", "detail"));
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
