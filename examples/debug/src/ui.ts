import type { Report } from "./worker.js";

// shortcut: the Shell protocol is not defined yet, align with @deplocloud/sdk/ui when it is
function callFunction(fn: string, input: object = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) =>
      data.ok ? resolve(data.value) : reject(new Error(data.error));
    window.parent.postMessage({ type: "deplo.function", fn, input }, "*", [channel.port2]);
  });
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

const title = el("h1", "Debug");
const intro = el(
  "p",
  "Every action Deplo offers an extension, called on resources the suite creates and then deletes.",
  "muted",
);
const run = el("button", "Run suite", "primary");
const refresh = el("button", "Refresh");
const status = el("p", "", "muted");
const toolbar = el("div", "", "toolbar");
toolbar.append(run, refresh);
const body = el("div");
document.body.append(title, intro, toolbar, status, body);

function render(report: Report | null) {
  body.replaceChildren();
  if (!report) {
    status.textContent = "No report yet. Run the suite to make one.";
    return;
  }
  const failed = report.checks.filter((c) => !c.ok).length;
  status.textContent = `${report.checks.length - failed} OK, ${failed} ERROR. Run by ${report.trigger}, finished ${new Date(report.finishedAt).toLocaleString()}.`;
  const table = el("table");
  const head = table.createTHead().insertRow();
  for (const h of ["Action", "Result", "Detail"]) head.append(el("th", h));
  const rows = table.createTBody();
  for (const c of report.checks) {
    const row = rows.insertRow();
    row.insertCell().append(el("code", c.action));
    row.insertCell().append(el("span", c.ok ? "OK" : "ERROR", c.ok ? "ok" : "error"));
    row.insertCell().append(el("code", (c.ok ? c.value : c.error) ?? "", "detail"));
  }
  body.append(table);
}

async function load(fn: string, busy: string) {
  run.disabled = refresh.disabled = true;
  status.textContent = busy;
  try {
    render((await callFunction(fn)) as Report | null);
  } catch (e) {
    status.textContent = `Could not load the report: ${(e as Error).message}`;
  } finally {
    run.disabled = refresh.disabled = false;
  }
}

run.onclick = () => load("debug.run", "Running the suite");
refresh.onclick = () => load("debug.report", "Loading the report");
load("debug.report", "Loading the report");
