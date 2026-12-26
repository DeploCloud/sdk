import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import type { EventName } from "../manifest/events.js";
import { type Answers, FakeHost } from "../test/index.js";
import { buildProject, readManifest } from "./commands.js";
import { SHELL } from "./dev-shell.js";

const TYPES: Record<string, string> = {
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
// What Deplo sends with an extension's page, so a page that breaks it breaks here first.
const PAGE_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
// Deplo puts its own fonts under every page; here they are the system's, by the same names.
const BASE = `:root { --font-sans: system-ui, sans-serif; --font-mono: ui-monospace, monospace }
body, button, input, select, textarea { font-family: var(--font-sans) }
code, kbd, pre, samp { font-family: var(--font-mono) }
`;
const SERVED = /^\/files\/((?:dist|static)(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+)$/;
const MAX_BODY = 1024 * 1024;

const json = (path: string) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;

/** When anything the build reads last changed. */
function changedAt(root: string): number {
  const src = join(root, "src");
  const files = existsSync(src)
    ? readdirSync(src, { recursive: true, encoding: "utf8" }).map((f) => join(src, f))
    : [];
  return Math.max(...[join(root, "manifest.json"), ...files].map((f) => statSync(f).mtimeMs));
}

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new Error("the body is over 1 MB");
  }
  return JSON.parse(raw || "{}");
}

/**
 * Serves the extension's pages in the same sandboxed frame Deplo uses, over a FakeHost.
 * dev.json, beside the manifest and never packed, holds its `settings` and `answers`.
 */
export async function dev(
  root: string,
  port: number,
): Promise<{ url: string; host: FakeHost; close(): void }> {
  const tables = () => json(join(root, "db/schema.json"));
  let schema = JSON.stringify(tables());
  const host = new FakeHost({
    manifest: readManifest(root),
    db: tables(),
    fetch: globalThis.fetch,
  });
  let built = 0;
  // Rebuilt when something changed since the last build: reload the page to see it.
  const rebuild = async () => {
    const data = (json(join(root, "dev.json")) ?? {}) as {
      settings?: Record<string, string>;
      answers?: Answers;
    };
    host.settings = data.settings ?? {};
    host.answers = data.answers ?? {};
    const declared = JSON.stringify(tables());
    if (declared !== schema) {
      host.declare(tables());
      console.warn("db/schema.json changed: its tables start again, empty.");
      schema = declared;
    }
    const at = changedAt(root);
    if (at === built) return;
    host.manifest = readManifest(root);
    await buildProject(root);
    built = at;
  };
  // Every run loads the worker's one file anew, as Deplo's fresh VM does: nothing in memory outlives it.
  let runs = 0;
  const load = async () => {
    const entry = host.manifest.worker?.entry;
    const source = entry ? `${readFileSync(join(root, entry), "utf8")}\n//${++runs}` : "";
    host.worker = await import(
      `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
    );
  };
  let building = Promise.resolve();
  const refresh = () => {
    const turn = building.then(rebuild);
    building = turn.catch(() => {});
    return turn;
  };

  const run = ({ kind, name, input }: Record<string, unknown>): Promise<unknown> => {
    const target = String(name);
    if (kind === "schedule") return host.schedule(target);
    if (kind === "event") return host.event(target as EventName, input as object);
    if (kind === "webhook") return host.webhook(target, input as object);
    return host.call(target, input);
  };

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const { pathname, searchParams } = new URL(req.url ?? "/", "http://localhost");
    const send = (type: string, body: string | Uint8Array, headers = {}, status = 200) =>
      res
        .writeHead(status, { "content-type": type, "cache-control": "no-store", ...headers })
        .end(body);
    const reply = (value: unknown) => send("application/json", JSON.stringify(value));
    // Another site open in the browser may neither read this nor run a function.
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "");
    if (!local || (req.method === "POST" && req.headers["x-deplo-dev"] !== "1"))
      return send("text/plain", "Forbidden", {}, 403);

    if (pathname === "/") return send("text/html; charset=utf-8", SHELL);
    if (pathname === "/state") {
      await refresh();
      const dir = join(root, "locales");
      const locales = existsSync(dir)
        ? readdirSync(dir).map((f) => [f.replace(/\.json$/, ""), json(join(dir, f))])
        : [];
      return reply({ manifest: host.manifest, locales: Object.fromEntries(locales) });
    }
    if (pathname === "/frame") {
      const { ui } = host.manifest;
      if (!ui) return send("text/plain", "This extension has no page.", {}, 404);
      // Dark before the page's own script runs: a browser paints it white until then.
      const base = `<meta name="color-scheme" content="${searchParams.get("mode") === "dark" ? "dark" : "light"}"><link rel="stylesheet" href="/base.css">`;
      const style = ui.styles ? `<link rel="stylesheet" href="/files/${ui.styles}">` : "";
      return send(
        "text/html; charset=utf-8",
        `<!doctype html><html><head><meta charset="utf-8">${base}${style}</head><body><script type="module" src="/files/${ui.entry}"></script></body></html>`,
        { "content-security-policy": PAGE_CSP },
      );
    }
    if (pathname === "/base.css") return send("text/css", BASE);
    if (pathname === "/run" && req.method === "POST") {
      const asked = await bodyOf(req);
      const shown = host.toasts.length;
      let result: unknown;
      try {
        await refresh();
        await load();
        result = { ok: true, value: await run(asked) };
      } catch (e) {
        const { code = "UNAVAILABLE", message } = e as { code?: string; message: string };
        console.error(`${asked.kind} ${asked.name}: ${code}: ${message}`);
        result = { ok: false, error: { code, message } };
      }
      return reply({
        result,
        calls: host.calls,
        toasts: host.toasts.slice(shown),
        badges: [...host.badges],
      });
    }
    const file = SERVED.exec(pathname)?.[1];
    const type = file && TYPES[extname(file)];
    if (type && existsSync(join(root, file)))
      return send(type, readFileSync(join(root, file)), { "access-control-allow-origin": "*" });
    return send("text/plain", "Not found", {}, 404);
  };

  await refresh();
  const server = createServer((req, res) => {
    answer(req, res).catch((e: Error) => {
      console.error(e.message);
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end(e.message);
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail).listen(port, "127.0.0.1", done);
  });
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    host,
    close: () => void server.close(),
  };
}
