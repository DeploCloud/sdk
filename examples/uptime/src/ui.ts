import { DeploError, defineUI, type UI } from "@deplocloud/sdk/ui";
import type { Overview } from "./worker.js";

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  props: Record<string, unknown> = {},
): HTMLElementTagNameMap[K] =>
  Object.assign(document.createElement(tag), { textContent: text }, props);

// A monitor that watches nothing yet: its pulse goes flat, then out of what is known.
const DRAWING = `<svg width="144" height="108" viewBox="0 0 96 72" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="3" y="3" width="90" height="54" rx="7"/>
  <path d="M38 57v11m20-11v11M28 69h40"/>
  <path d="M12 32h12l5-13 8 24 6-16 3 5h6"/><path d="M57 32h27" stroke-dasharray="3 4"/>
</svg>`;

function mount(ui: UI) {
  const { t } = ui;
  const status = el("p", "", { className: "status" });
  status.setAttribute("role", "status");
  const body = el("div");
  document.body.append(
    el("h1", t("pages./.title")),
    el("p", t("ui.intro"), { className: "muted" }),
    status,
    body,
  );
  const when = (iso: string) => new Date(iso).toLocaleString(ui.lang);

  /** Runs one function of the worker, then shows the new state; a refusal is said, never thrown. */
  async function act(fn: string, input: object, refused?: string) {
    for (const b of document.querySelectorAll("button")) b.disabled = true;
    status.className = "status";
    status.textContent = "";
    let failure = "";
    try {
      if ((await ui.call(fn, input)) === false && refused) failure = t(refused);
    } catch (e) {
      failure = t(`ui.errors.${e instanceof DeploError ? e.code : "INTERNAL"}`);
    }
    await load();
    if (failure) fail(failure);
  }
  const fail = (text: string) => {
    status.className = "status failed";
    status.textContent = text;
  };

  async function load() {
    try {
      render(await ui.call<Overview>("uptime.overview"));
    } catch (e) {
      fail(t(`ui.errors.${e instanceof DeploError ? e.code : "INTERNAL"}`));
      for (const b of document.querySelectorAll("button")) b.disabled = false;
    }
  }

  function table(caption: string, columns: string[], rows: (Node | string)[][]) {
    const node = el("table");
    node.append(el("caption", caption));
    const head = node.createTHead().insertRow();
    for (const c of columns) head.append(el("th", c ? t(`ui.column.${c}`) : "", { scope: "col" }));
    const cells = node.createTBody();
    for (const r of rows) {
      const row = cells.insertRow();
      for (const c of r) row.insertCell().append(c);
    }
    const scroll = el("div", "", { className: "table-scroll" });
    scroll.append(node);
    return scroll;
  }

  function render(o: Overview) {
    const parts: Node[] = [];
    if (o.paused) parts.push(el("p", t("ui.paused"), { className: "notice" }));
    if (o.slackError)
      parts.push(
        el("p", t("ui.slackError", { reason: o.slackError }), { className: "notice bad" }),
      );

    const empty = el("div", "", { className: "empty", innerHTML: DRAWING });
    empty.append(el("p", t("ui.empty")));
    parts.push(
      o.checks.length
        ? table(
            t("ui.checks"),
            ["app", "state", "since", "options", ""],
            o.checks.map((c) => {
              const state = o.paused ? "paused" : c.state;
              const reason = c.reason && state === "down" ? ` - ${t(`ui.reason.${c.reason}`)}` : "";
              const options = [
                c.logText && t("ui.option.log", { text: c.logText }),
                c.restart && t("ui.option.restart"),
              ].filter(Boolean);
              const remove = el("button", t("ui.remove"));
              remove.setAttribute("aria-label", t("ui.removeOne", { app: c.name }));
              remove.onclick = () => act("uptime.remove_check", { appId: c.appId });
              return [
                c.name,
                el("span", t(`ui.state.${state}`) + reason, { className: `state ${state}` }),
                when(c.since),
                options.join(", ") || "-",
                remove,
              ];
            }),
          )
        : empty,
    );

    if (o.apps.length) parts.push(addForm(o));
    parts.push(settings(o));
    if (o.incidents.length)
      parts.push(
        table(
          t("ui.incidents"),
          ["app", "reason", "from", "to"],
          o.incidents.map((i) => [
            i.name,
            t(`ui.reason.${i.reason}`),
            when(i.startedAt),
            i.endedAt ? when(i.endedAt) : t("ui.ongoing"),
          ]),
        ),
      );
    body.replaceChildren(...parts);
  }

  function field(label: string, input: HTMLElement) {
    const node = el("label", "", { className: "field" });
    node.append(el("span", label), input);
    return node;
  }

  /** The sandboxed frame may not submit a form: its button and the Enter key run the same thing. */
  function onSubmit(form: HTMLElement, button: HTMLButtonElement, run: () => void) {
    button.onclick = run;
    form.onkeydown = (e) => {
      if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
      e.preventDefault();
      button.click();
    };
  }

  function addForm(o: Overview) {
    const form = el("section", "", { className: "form" });
    const app = el("select");
    app.append(...o.apps.map((a) => new Option(a.name, a.id)));
    // Opened from an app's page: that app is the one meant.
    if (o.apps.some((a) => a.id === ui.appId)) app.value = ui.appId as string;
    const log = el("input", "", { maxLength: 200 });
    const restart = el("input", "", { type: "checkbox" });
    const box = el("label", "", { className: "box" });
    box.append(restart, el("span", t("ui.form.restart")));
    const add = el("button", t("ui.form.add"), { className: "primary" });
    form.append(
      el("h2", t("ui.form.title")),
      field(t("ui.form.app"), app),
      field(t("ui.form.log"), log),
      box,
      add,
    );
    onSubmit(form, add, () =>
      act("uptime.add_check", { appId: app.value, logText: log.value, restart: restart.checked }),
    );
    return form;
  }

  function settings(o: Overview) {
    const form = el("section", "", { className: "form" });
    const channel = el("input", "", { value: o.channel ?? "", placeholder: "#alerts" });
    const save = el("button", t("ui.channel.save"));
    const pause = el("button", t(o.paused ? "ui.resume" : "ui.pause"));
    pause.onclick = () => act("uptime.pause_all", { paused: !o.paused });
    const buttons = el("div", "", { className: "buttons" });
    buttons.append(save, pause);
    form.append(el("h2", t("ui.team")), field(t("ui.channel.label"), channel), buttons);
    onSubmit(form, save, () =>
      act("uptime.set_channel", { channel: channel.value }, "ui.channel.invalid"),
    );
    return form;
  }

  load();
}

// Outside Deplo there are no messages to translate with: the SDK's own reason is all there is.
defineUI().then(mount, (e: Error) =>
  document.body.append(el("p", e.message, { className: "status failed" })),
);
