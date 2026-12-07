import { type ActionName, type DeploClient, defineUI } from "@deplocloud/sdk/ui";
import { probe, READS, type Result, runAll } from "./probe.js";

// Declared in the manifest, but the 0.1 SDK has no API for them yet.
const NO_API_YET = ["storage.read", "storage.write", "ui.toast", "net.fetch", "settings"];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  ...children: Node[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  e.append(...children);
  return e;
}

function table(results: Result[]): HTMLElement {
  const out = el("pre");
  const rows = results.map((r) => {
    const row = el(
      "tr",
      undefined,
      el("td", r.action),
      el("td", r.ok ? "ok" : "fail"),
      el("td", `${r.ms} ms`),
      el("td", r.code ?? r.problems?.join("; ") ?? ""),
    );
    row.className = r.ok ? "ok" : "fail";
    row.onclick = () => {
      out.textContent = JSON.stringify(r, null, 2);
    };
    return row;
  });
  const passed = results.filter((r) => r.ok).length;
  return el(
    "div",
    undefined,
    el("p", `${passed}/${results.length} passed. Click a row for its output.`),
    el("table", undefined, ...rows),
    out,
  );
}

function probesPage(root: HTMLElement, deplo: DeploClient) {
  const result = el("div");
  const run = el("button", "Run every read probe");
  run.onclick = async () => {
    run.disabled = true;
    result.replaceChildren(el("p", "Running"));
    result.replaceChildren(table(await runAll(deplo)));
    run.disabled = false;
  };
  root.append(
    el("h1", "Probes"),
    run,
    result,
    el("p", `No SDK API yet for: ${NO_API_YET.join(", ")}.`),
  );
}

function callPage(root: HTMLElement, deplo: DeploClient) {
  const action = el("input");
  action.placeholder = "apps.read";
  action.setAttribute("list", "reads");
  const reads = el(
    "datalist",
    undefined,
    ...READS.map((r) => Object.assign(el("option"), { value: r })),
  );
  reads.id = "reads";
  const input = el("textarea", '{ "appId": "" }');
  const sure = el("input");
  sure.type = "checkbox";
  const result = el("div");
  const call = el("button", "Call");
  call.onclick = async () => {
    const name = action.value.trim() as ActionName;
    if (!(READS as readonly string[]).includes(name) && !sure.checked) {
      result.replaceChildren(el("p", `${name} is not a read: tick the box to run it.`));
      return;
    }
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(input.value || "{}");
    } catch {
      result.replaceChildren(el("p", "Input is not valid JSON."));
      return;
    }
    result.replaceChildren(table([await probe(deplo, name, args)]));
  };
  root.append(
    el("h1", "Call an action"),
    el("label", "Action ", action),
    reads,
    el("label", "Input (JSON) ", input),
    el("label", undefined, sure, document.createTextNode(" This action can change data")),
    call,
    result,
  );
}

// Re-renders when the Shell sends a new theme, to check the live switch.
function contextPage(root: HTMLElement, path: string) {
  const box = el("div");
  const render = () => {
    const s = document.documentElement.style;
    const vars = Array.from(s)
      .filter((k) => k.startsWith("--"))
      .sort();
    box.replaceChildren(
      el("p", `path: ${path}`),
      el("p", `color-scheme: ${s.colorScheme || "(unset)"}`),
      el(
        "table",
        undefined,
        ...vars.map((k) => el("tr", undefined, el("td", k), el("td", s.getPropertyValue(k)))),
      ),
    );
  };
  new MutationObserver(render).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style"],
  });
  render();
  root.append(el("h1", "Context and theme"), box);
}

defineUI({
  mount(root, { deplo, path }) {
    if (path === "/call") callPage(root, deplo);
    else if (path === "/context") contextPage(root, path);
    else probesPage(root, deplo);
  },
});
