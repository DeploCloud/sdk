import type { Brand } from "../ui/index.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#0a0a0a;--mut:#737373;--line:#e5e5e5;--card:#fafafa;--acc:#171717;font:14px/1.5 system-ui,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#fafafa;--mut:#a3a3a3;--line:#262626;--card:#141414;--acc:#fafafa}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg)}
.wrap{display:flex;min-height:100vh}nav{width:240px;border-inline-end:1px solid var(--line);padding:16px;display:flex;flex-direction:column;gap:4px}
nav h2{font-size:12px;color:var(--mut);margin:16px 8px 4px;font-weight:500}nav a{display:block;padding:6px 8px;border-radius:6px;color:inherit;text-decoration:none}
nav a[aria-current]{background:var(--card)}nav a:hover{background:var(--card)}
.brand{font-weight:600;padding:4px 8px 12px;display:flex;gap:8px;align-items:center}.brand img{height:20px}
main{flex:1;padding:24px;min-width:0}main.native{padding:48px}h1{font-size:20px;font-weight:600;margin:0 0 16px}iframe{width:100%;border:0;display:block;transition:height .2s ease;min-height:120px}
select,input,button{font:inherit;padding:6px 10px;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:inherit}
button{background:var(--acc);color:var(--bg);border-color:var(--acc);cursor:pointer}
.card{border:1px solid var(--line);border-radius:8px;padding:16px;background:var(--card);margin-bottom:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.card .row+.row{margin-top:12px}.mut{color:var(--mut)}
.pill{border:1px solid var(--line);border-radius:999px;padding:2px 8px;font-size:12px}.good{color:#16a34a}.warn{color:#d97706}.bad{color:#dc2626}
#toast{position:fixed;inset-block-end:16px;inset-inline-end:16px;display:flex;flex-direction:column;gap:8px}
#toast div{background:var(--acc);color:var(--bg);padding:8px 12px;border-radius:6px}
.login{max-width:420px;margin:15vh auto;text-wrap:balance}.stack{display:flex;flex-direction:column;gap:8px}.stack input{width:100%}summary{cursor:pointer;padding:4px 0}
.top{display:flex;align-items:center;justify-content:space-between;gap:8px}#links{display:flex;flex-direction:column;gap:4px}
.menu{display:none;background:transparent;color:inherit;border-color:var(--line)}
@media (max-width:720px){.wrap{flex-direction:column}nav{width:auto;border:0;border-block-end:1px solid var(--line);padding:12px 16px}
.brand{padding:0}.menu{display:block}#links{display:none;padding-block-start:12px}nav.open #links{display:flex}main{padding:0}main.native{padding:24px}}
`;

export const SHELL_HTML = (b: Brand) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(b.name)}</title><style>${STYLE}</style></head>
<body><div id="app"></div><div id="toast" role="status"></div><script src="/shell.js" type="module"></script></body></html>`;

export const ACTIVATE_HTML = (
  b: Brand,
  msg: string,
  ok: boolean,
  deploUrl: string,
) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(b.name)}</title><style>${STYLE}</style></head>
<body><div class="login card">
<h1>${ok ? "You are all set" : `Welcome to ${esc(b.name)}`}</h1>
${
  ok
    ? `<p>${esc(msg)} <a href="${esc(deploUrl)}">Sign in</a></p>`
    : `<p class="mut">Choose the password you will sign in with.</p>
<form method="post" class="row"><input type="password" name="password" minlength="12" required autocomplete="new-password" aria-label="Password" style="flex:1"><button>Save</button></form>
${msg ? `<p class="bad">${esc(msg)}</p>` : ""}`
}
</div></body></html>`;

// A sign-in link that did not work: why, and where to sign in instead.
export const LINK_HTML = (b: Brand, msg: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(b.name)}</title><style>${STYLE}</style></head>
<body><div class="login card">
<h1>This link does not work</h1>
<p class="mut">${esc(msg.charAt(0).toUpperCase() + msg.slice(1))}. <a href="/">Sign in</a></p>
</div></body></html>`;

// The Shell: it owns the page's context token and answers the frame over a MessagePort.
export const SHELL_JS = `
const $ = (h) => { const t = document.createElement("template"); t.innerHTML = h.trim(); return t.content.firstElementChild; };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const api = async (path, init = {}) => {
  const r = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init.headers || {}) } });
  const b = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(b?.error?.message || r.statusText), { code: b?.error?.code || "INTERNAL" });
  return b;
};
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body) });
const toast = (m) => { const d = $("<div>" + esc(m) + "</div>"); document.getElementById("toast").append(d); setTimeout(() => d.remove(), 4000); };
const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => {
  const d = dark.matches;
  return { scheme: d ? "dark" : "light", vars: {
    "--background": d ? "#0a0a0a" : "#ffffff", "--foreground": d ? "#fafafa" : "#0a0a0a",
    "--card": d ? "#141414" : "#fafafa", "--muted": d ? "#262626" : "#f5f5f5", "--muted-foreground": d ? "#a3a3a3" : "#737373",
    "--border": d ? "#262626" : "#e5e5e5", "--input": d ? "#262626" : "#e5e5e5", "--ring": "#a3a3a3",
    "--primary": d ? "#fafafa" : "#171717", "--primary-foreground": d ? "#171717" : "#fafafa", "--accent": d ? "#262626" : "#f5f5f5",
    "--destructive": "#dc2626", "--success": "#16a34a", "--warning": "#d97706", "--info": "#2563eb",
    "--radius": "0.5rem", "--font-sans": "system-ui, sans-serif" } };
};
const app = document.getElementById("app");
let me = null, team = null, nav = { instance: [], team: [] }, frame = null;

async function login() {
  app.replaceChildren($(\`<form class="login card"><h1>Sign in</h1>
    <p class="mut">Use your \${esc(document.title)} account. The panel checks your password; it is never kept here.</p>
    <div class="stack"><input name="e" type="email" autocomplete="username" aria-label="Email" placeholder="Email">
    <input name="p" type="password" autocomplete="current-password" aria-label="Password" placeholder="Password">
    <details><summary class="mut">Sign in with an API token</summary><input name="t" type="password" aria-label="API token" placeholder="API token"></details>
    <button>Sign in</button></div><p class="bad" id="err"></p></form>\`));
  app.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = f.t.value ? { token: f.t.value } : { email: f.e.value, password: f.p.value };
    try { await post("/session", body); start(); } catch (x) { app.querySelector("#err").textContent = x.message; }
  };
}

async function start() {
  me = await api("/session").catch(() => null);
  if (!me) return login();
  const asked = new URLSearchParams(location.search).get("team");
  if (asked) { localStorage.setItem("team", asked); history.replaceState(null, "", "/" + location.hash); }
  team = localStorage.getItem("team") || me.teams[0]?.id || null;
  if (!me.teams.some((t) => t.id === team)) team = me.teams[0]?.id || null;
  nav = await api("/shell/nav" + (team ? "?team=" + team : ""));
  if (!location.hash && nav.landing) location.hash = "#" + nav.landing;
  render();
}

// A page is current on its own path and below it; an extension's root page only on its own path.
function link(href, label) {
  const here = location.hash.slice(1).split("?")[0], to = href.split("?")[0];
  const cur = here === to || (here.startsWith(to + "/") && !/^\\/extensions\\/[a-z0-9-]+$/.test(to));
  return \`<a href="#\${href}" \${cur ? 'aria-current="page"' : ""}>\${esc(label)}</a>\`;
}

function render() {
  const ext = (list, area) => list.map((e) => (e.pages.length === 1 && e.pages[0].title === e.name ? "" : "<h2>" + esc(e.name) + "</h2>") + e.pages.map((p) => link("/extensions/" + e.slug + (p.path === "/" ? "" : p.path) + (area === "team" ? "?team=" + team : ""), p.title)).join("")).join("");
  const side = $(\`<nav>
    <div class="top"><div class="brand">\${me.brand.logoUrl ? \`<img src="\${esc(me.brand.logoUrl)}" alt="">\` : ""}\${esc(me.brand.name)}</div>
    <button class="menu" aria-expanded="false" aria-controls="links">Menu</button></div><div id="links">
    \${me.teams.length ? \`<select aria-label="Team">\${me.teams.map((t) => \`<option value="\${t.id}" \${t.id === team ? "selected" : ""}>\${esc(t.name)}</option>\`).join("")}</select>\` : ""}
    \${team ? link("/apps", "Apps") : ""}
    \${ext(nav.team, "team")}\${ext(nav.instance, "instance")}
    <h2>\${esc(me.name)}</h2><a href="#" id="out">Sign out</a></div></nav>\`);
  const menu = side.querySelector(".menu");
  menu.onclick = () => menu.setAttribute("aria-expanded", String(side.classList.toggle("open")));
  side.querySelector("select")?.addEventListener("change", (e) => { localStorage.setItem("team", e.target.value); location.hash = "#/apps"; start(); });
  side.querySelector("#out").onclick = async (e) => { e.preventDefault(); await api("/session", { method: "DELETE" }); location.hash = ""; login(); };
  const main = $("<main></main>");
  app.replaceChildren($('<div class="wrap"></div>'));
  app.firstChild.append(side, main);
  route(main);
}

function route(main) {
  const h = location.hash.slice(1) || "/apps";
  const [path, query] = h.split("?");
  const m = /^\\/extensions\\/([a-z0-9-]+)(\\/.*)?$/.exec(path);
  if (m) return openPage(main, m[1], m[2] || "/", new URLSearchParams(query).get("team"));
  const a = /^\\/apps\\/([^/]+)$/.exec(path);
  if (a) return appPage(main, a[1]);
  return appsPage(main);
}

async function appsPage(main) {
  main.classList.add("native");
  if (!team) return main.append($('<p class="mut">You are in no team yet.</p>'));
  const apps = await api("/shell/apps?team=" + team).catch(() => []);
  main.append($("<h1>Apps</h1>"));
  if (!apps.length) main.append($('<p class="mut">No Apps in this team yet.</p>'));
  for (const x of apps) main.append($(\`<a class="card row" style="color:inherit;text-decoration:none" href="#/apps/\${x.id}"><strong>\${esc(x.name)}</strong><span class="pill">\${esc(x.status)}</span><span class="mut">\${esc(x.url || "")}</span></a>\`));
}

async function appPage(main, appId) {
  main.classList.add("native");
  const apps = await api("/shell/apps?team=" + team).catch(() => []);
  const x = apps.find((y) => y.id === appId);
  main.append($(\`<h1>\${esc(x?.name || appId)}</h1>\`));
  const [badges, actions, tabs] = await Promise.all(["app.sidebar", "app.actions", "app.tabs"].map((slot) => post("/shell/slot", { slot, teamId: team, appId }).catch(() => [])));
  // One card per extension: its name, its badges, then its buttons.
  const cards = new Map();
  const card = (s) => cards.get(s.slug) || (cards.set(s.slug, main.appendChild($(\`<div class="card"><div class="mut">\${esc(s.name)}</div></div>\`))), cards.get(s.slug));
  for (const s of badges) card(s).append($(\`<div class="row">\${s.content.items.map((b) => \`<span class="pill \${b.tone}" title="\${esc(b.hint)}">\${esc(b.label)}\${b.value ? ": " + esc(b.value) : ""}</span>\`).join("")}</div>\`));
  for (const s of actions) {
    const row = $('<div class="row"></div>');
    for (const a of s.content.items) {
      const btn = $(\`<button>\${esc(a.label)}</button>\`);
      btn.onclick = async () => {
        if (a.sensitive && !confirm(a.label + "?\\n\\n" + s.name + " will do this with your permission.")) return;
        try { const { ctx } = await post("/shell/open", { slug: s.slug, teamId: team }); await post("/shell/call", { ctx, fn: a.function, input: { appId } }); toast(a.label + ": done"); }
        catch (e) { toast(e.message); }
      };
      row.append(btn);
    }
    card(s).append(row);
  }
  for (const s of tabs) for (const t of s.content.items) main.append($(\`<p>\${link("/extensions/" + s.slug + t.page + "?team=" + team, s.name + ": " + t.title)}</p>\`));
}

async function openPage(main, slug, path, teamId) {
  const entry = [...nav.instance, ...nav.team].find((e) => e.slug === slug);
  if (!entry || !entry.entry) return main.append($('<p class="mut">This page is not available to you.</p>'));
  let { ctx } = await post("/shell/open", { slug, teamId });
  const renew = setInterval(async () => { ({ ctx } = await post("/shell/open", { slug, teamId })); }, 8 * 60_000);
  frame?.close();
  const f = $('<iframe sandbox="allow-scripts allow-forms" title=""></iframe>');
  f.title = entry.name;
  f.src = "/ext/" + slug + "/frame.html";
  main.append(f);
  const ch = new MessageChannel();
  const port = ch.port1;
  const reply = (id, p) => p.then((value) => port.postMessage({ type: "result", id, ok: true, value }), (e) => port.postMessage({ type: "result", id, ok: false, error: { code: e.code || "INTERNAL", message: e.message } }));
  port.onmessage = ({ data: m }) => {
    if (m.type === "resize") f.style.height = Math.min(m.height, 20000) + "px";
    else if (m.type === "toast") toast(m.message);
    else if (m.type === "open" && /^https:\\/\\//.test(m.url)) window.open(m.url, "_blank", "noopener,noreferrer");
    else if (m.type === "download") { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([m.data], { type: m.mime })); a.download = m.name; a.click(); }
    else if (m.type === "navigate") {
      if (m.panel) { location.hash = "#" + m.path; return; }
      const next = "#/extensions/" + slug + (m.path === "/" ? "" : m.path) + (teamId ? "?team=" + teamId : "");
      history[m.replace ? "replaceState" : "pushState"](null, "", next);
      port.postMessage({ type: "route", path: m.path });
    } else if (m.type === "request") {
      if (m.op === "fn") reply(m.id, post("/shell/call", { ctx, fn: m.name, input: m.input }).then((r) => r.value));
      else if (m.op === "confirm") reply(m.id, Promise.resolve(confirm(m.confirm.title + (m.confirm.body ? "\\n\\n" + m.confirm.body : ""))));
      else if (m.op === "copy") reply(m.id, navigator.clipboard.writeText(m.text));
      else if (m.op === "destination") reply(m.id, confirm(entry.name + " wants to reach " + m.url + " (" + m.purpose + "). Allow it?") ? post("/shell/destination", { ctx, purpose: m.purpose, url: m.url }) : Promise.reject(Object.assign(new Error("Not allowed"), { code: "FORBIDDEN" })));
    }
  };
  f.onload = async () => {
    const init = await post("/shell/init", { ctx, path, theme: theme() });
    f.contentWindow.postMessage(init, "*", [ch.port2]);
  };
  dark.onchange = () => port.postMessage({ type: "theme", theme: theme() });
  frame = { close() { clearInterval(renew); port.close(); } };
}

addEventListener("hashchange", () => me && render());
start();
`;
