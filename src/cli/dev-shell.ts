// The page `deplo-ext dev` serves: Deplo's side of the frame, and buttons for what no page starts.
// Its colours are the system's own: Deplo's are not copied here, where they would go stale.
export const SHELL = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>deplo-ext dev</title>
<style>
  :root { color-scheme: light dark; font: 14px system-ui, sans-serif }
  body { margin: 0; display: grid; grid-template: auto 1fr / 1fr 24rem; height: 100vh }
  header { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; padding: .5rem .75rem; border-bottom: 1px solid GrayText }
  iframe { border: 0; width: 100%; height: 100% }
  aside { overflow: auto; padding: .75rem; border-inline-start: 1px solid GrayText }
  aside h2 { font-size: 1em; margin: 1rem 0 .5rem }
  aside button { display: block; margin-block-end: .25rem }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px }
</style></head>
<body>
<header>
  <strong id="name"></strong>
  <label>Page <select id="page"></select></label>
  <label>Language <select id="lang"></select></label>
  <label>Theme <select id="mode"><option>light</option><option>dark</option></select></label>
  <label>App id <input id="app" size="14" placeholder="opened from no app"></label>
  <label>Query <input id="query" size="14" placeholder="customer=u_1"></label>
  <button id="reload">Reload</button>
</header>
<iframe id="frame" title="Extension page" sandbox="allow-scripts"></iframe>
<aside>
  <label>Input, as JSON<br><textarea id="input" rows="3" cols="34">{}</textarea></label>
  <div id="runs"></div>
  <h2>Slots</h2><pre id="drawn">none</pre>
  <h2>Last run</h2><pre id="log" aria-live="polite">nothing yet</pre>
</aside>
<script type="module">
  const $ = (id) => document.getElementById(id);
  const { manifest, locales } = await (await fetch("/state")).json();
  let port;
  const options = (select, values) => select.replaceChildren(...values.map((v) => new Option(v, v)));
  $("name").textContent = manifest.name + " " + manifest.version;
  options($("page"), (manifest.ui?.pages ?? []).map((p) => p.path));
  options($("lang"), Object.keys(locales).length ? Object.keys(locales) : ["en"]);
  if (locales.en) $("lang").value = "en";
  $("mode").value = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

  const pairs = { background: "Canvas", foreground: "CanvasText", card: "Canvas", "card-foreground": "CanvasText", popover: "Canvas", "popover-foreground": "CanvasText", primary: "CanvasText", "primary-foreground": "Canvas", secondary: "ButtonFace", "secondary-foreground": "ButtonText", muted: "ButtonFace", "muted-foreground": "GrayText", accent: "ButtonFace", "accent-foreground": "ButtonText", destructive: "red", "destructive-foreground": "white", success: "green", warning: "darkorange", info: "dodgerblue", border: "GrayText", input: "GrayText", ring: "Highlight", radius: "8px" };
  const vars = Object.fromEntries(Object.entries(pairs).map(([k, v]) => ["--" + k, v]));
  ["dodgerblue", "green", "hotpink", "orange", "teal"].forEach((c, i) => { vars["--chart-" + (i + 1)] = c; });
  const theme = () => ({ mode: $("mode").value, vars });

  // As Deplo does: a toast or a badge that is a key of the locales shows its message.
  const said = (text) => locales[$("lang").value]?.[text] ?? locales.en?.[text] ?? text;
  async function run(kind, name, input) {
    const answer = await fetch("/run", { method: "POST", headers: { "x-deplo-dev": "1" }, body: JSON.stringify({ kind, name, input }) }).then((r) => r.json());
    const lines = answer.calls.map((c) => c.action + " " + JSON.stringify(c.input) + (c.error ? "  -> " + c.error : ""));
    const toasts = answer.toasts.map((t) => "toast (" + t.kind + "): " + said(t.message));
    $("log").textContent = [kind + " " + name, ...lines, ...toasts, JSON.stringify(answer.result, null, 2)].join("\\n");
    $("drawn").textContent = answer.drawn.map(([where, d]) => [
      where + (d.badge ? ": " + said(d.badge.label) + " (" + d.badge.tone + ")" : ""),
      ...(d.rows ?? []).map((r) => "  " + said(r.label) + ": " + said(r.value)),
      ...(d.points?.length ? ["  " + d.points.length + " points"] : []),
    ].join("\\n")).join("\\n") || "none";
    return answer.result;
  }
  const button = (kind, name) => {
    const b = document.createElement("button");
    b.textContent = kind + ": " + name;
    b.onclick = () => {
      let input;
      try { input = JSON.parse($("input").value || "{}"); }
      catch { $("log").textContent = "The input is not JSON."; return; }
      run(kind, name, input);
    };
    return b;
  };
  $("runs").append(
    ...Object.keys(manifest.actions ?? {}).map((f) => button("function", f)),
    ...(manifest.schedules ?? []).map((s) => button("schedule", s.id)),
    ...manifest.permissions.filter((p) => p.startsWith("events.subscribe: ")).map((p) => button("event", p.slice(18))),
    ...(manifest.webhooks ?? []).map((w) => button("webhook", w.id)),
  );

  const load = () => {
    port?.close();
    port = undefined;
    // A new query, so a changed fragment alone still reloads the frame.
    $("frame").src = "/frame?mode=" + $("mode").value + "&" + Date.now() + "#" + $("page").value;
  };
  addEventListener("message", (e) => {
    if (e.source !== $("frame").contentWindow || e.data?.type !== "deplo.connect" || !e.ports[0]) return;
    port = e.ports[0];
    const mine = port;
    mine.onmessage = async ({ data }) => {
      if (data.type === "navigate") {
        if (![...$("page").options].some((o) => o.value === data.path)) return;
        $("page").value = data.path;
        load();
      } else if (data.type === "open") {
        $("log").textContent = "The page opens " + data.path + " in the panel.";
      } else if (data.type === "download") {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([data.file.text], { type: data.file.type }));
        a.download = data.file.name;
        a.click();
      } else if (data.type === "call") {
        const r = await run("function", data.fn, data.input);
        mine.postMessage({ type: "result", id: data.id, ...r });
      }
    };
    const lang = $("lang").value;
    mine.postMessage({
      type: "init", v: e.data.v, lang, theme: theme(), brand: { name: "Deplo" },
      messages: { ...locales.en, ...locales[lang] },
      ...($("app").value ? { appId: $("app").value } : {}),
      query: Object.fromEntries(new URLSearchParams($("query").value)),
    });
  });
  for (const id of ["page", "lang", "app", "query"]) $(id).onchange = load;
  $("mode").onchange = () => {
    document.documentElement.style.colorScheme = $("mode").value;
    port?.postMessage({ type: "theme", theme: theme() });
  };
  $("reload").onclick = () => location.reload();
  $("mode").onchange();
  if (manifest.ui) load();
</script>
</body></html>
`;
