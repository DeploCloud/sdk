import { defineUI, type UIContext } from "@deplocloud/sdk/ui";
import type { Check } from "./worker.js";

type Row = Check & { uptime: number | null };
type Incident = { id: string; app_id: string; source: string; detail: string; at: string };
type App = { id: string; name: string; url: string };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

const TONE = { up: "good", down: "bad", pending: "neutral" } as const;
const LABEL = { up: "Answering", down: "Not answering", pending: "Waiting" } as const;

async function render(root: HTMLElement, ctx: UIContext) {
  const { checks, incidents } = await ctx.fn<{ checks: Row[]; incidents: Incident[] }>(
    "uptime.list",
  );
  const manage = ctx.can("ext.uptime.manage");
  const names = new Map(checks.map((c) => [c.app_id, c.app_name]));
  const refresh = () => render(root, ctx);
  const act = (label: string, run: () => Promise<unknown>, done: string) =>
    el("button", {
      className: "ghost",
      textContent: label,
      onclick: async () => {
        try {
          await run();
          ctx.toast(done, "success");
          await refresh();
        } catch (e) {
          ctx.toast((e as Error).message, "error");
        }
      },
    });

  const add = el("div", { className: "row" });
  if (manage) {
    const apps = await ctx.fn<App[]>("uptime.apps");
    const pick = el(
      "select",
      { ariaLabel: "App" },
      ...apps.map((a) => el("option", { value: a.id, textContent: a.name })),
    );
    const button = el("button", {
      textContent: "Add a check",
      onclick: async () => {
        const a = apps.find((x) => x.id === pick.value);
        if (!a) return;
        try {
          // A person approves the address in Deplo's own dialog; the page never grants it itself.
          await ctx.requestDestination("checks", a.url);
          await ctx.fn("uptime.add", { appId: a.id, name: a.name, url: a.url });
          ctx.toast(`${a.name} is checked every minute`, "success");
          await refresh();
        } catch (e) {
          ctx.toast((e as Error).message, "error");
        }
      },
    });
    if (apps.length) add.append(pick, button);
    else
      add.append(
        el("span", { className: "muted", textContent: "Every app with an address has a check." }),
      );
  }

  const list = checks.length
    ? el(
        "ul",
        { className: "list" },
        ...checks.map((c) =>
          el(
            "li",
            {},
            el(
              "div",
              {},
              el("strong", { textContent: c.app_name }),
              el("div", { className: "muted", textContent: c.url }),
            ),
            el("span", { className: `pill ${TONE[c.status]}`, textContent: LABEL[c.status] }),
            el("span", {
              className: "muted",
              textContent: c.uptime === null ? "No data yet" : `${c.uptime}% in 24 h`,
            }),
            el("span", {
              className: "muted",
              textContent: c.last_ms === null ? "" : `${c.last_ms} ms`,
            }),
            ...(manage
              ? [
                  act(
                    "Check now",
                    () => ctx.fn("uptime.check_now", { appId: c.app_id }),
                    "Checked",
                  ),
                  act(
                    "Remove",
                    async () => {
                      if (
                        await ctx.confirm({
                          title: `Stop checking ${c.app_name}?`,
                          confirmLabel: "Remove",
                          destructive: true,
                        })
                      )
                        await ctx.fn("uptime.remove", { id: c.id });
                    },
                    "Removed",
                  ),
                ]
              : []),
          ),
        ),
      )
    : el("p", { className: "muted", textContent: "No checks yet." });

  const history = incidents.length
    ? el(
        "ul",
        { className: "list" },
        ...incidents.map((i) =>
          el(
            "li",
            {},
            el("strong", { textContent: names.get(i.app_id) ?? i.app_id }),
            el("span", { textContent: i.detail }),
            el("span", {
              className: "muted",
              textContent: `${i.source === "deplo" ? "Seen by Deplo" : "Seen by Uptime"}, ${new Date(i.at).toLocaleString(ctx.locale)}`,
            }),
          ),
        ),
      )
    : el("p", { className: "muted", textContent: "Nothing happened yet." });

  root.replaceChildren(
    el("h1", { textContent: "Uptime" }),
    el("p", {
      className: "muted",
      textContent:
        "Each app is opened once a minute. Three misses in a row mark it as not answering.",
    }),
    ...(manage ? [add] : []),
    list,
    el("h2", { textContent: "What happened" }),
    history,
  );
}

defineUI({
  mount: (root, ctx) =>
    render(root, ctx).catch((e) =>
      root.replaceChildren(el("p", { textContent: (e as Error).message })),
    ),
});
