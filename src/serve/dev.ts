import { existsSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";
import { createHost } from "../host/host.js";
import { memoryHostStore } from "../host/memory.js";
import { processRuntime } from "../host/runtime/process.js";
import { sealer } from "../host/seal.js";
import type { Core } from "../host/types.js";
import { buildProject } from "../package/build.js";
import { DeploError } from "../v1/errors.js";
import { bun } from "./index.js";
import { opsFor } from "./ops.js";
import { front, type Person } from "./server.js";

const APPS = [
  { id: "app_web", slug: "web", name: "Web", status: "running", url: "https://web.acme.com" },
  { id: "app_api", slug: "api", name: "API", status: "stopped", url: "https://api.acme.com" },
].map((a) => ({ ...a, projectId: null, updatedAt: "2026-12-10T09:00:00.000Z" }));

// Answers for the actions a page or worker usually calls first; dev.json adds or replaces any.
const DEFAULTS: Record<string, (i: { appId?: string }) => unknown> = {
  "apps.list": () => APPS,
  "apps.read": (i) => ({
    ...(APPS.find((a) => a.id === i.appId) ?? fail("NOT_FOUND", "no such App")),
    latestDeployment: null,
  }),
  "apps.restart": () => ({ accepted: true }),
  "logs.read": () => ({ container: "web", lines: ["listening on :3000"], truncated: false }),
};

const fail = (code: "NOT_FOUND" | "UNAVAILABLE", m: string): never => {
  throw new DeploError(code, m);
};

export const DEV_PERSON: Person = {
  id: "usr_dev",
  name: "Developer",
  locale: "en",
  admin: true,
  teams: [{ id: "team_dev", name: "Acme", rank: "owner" }],
};

interface DevFile {
  actions?: Record<string, unknown>;
  settings?: Record<string, string | null>;
}

// The real Extension Host in memory, with the project installed and every permission held.
export async function devOps(dir: string, publicUrl: string) {
  const dev: DevFile = existsSync(join(dir, "dev.json"))
    ? JSON.parse(readFileSync(join(dir, "dev.json"), "utf8"))
    : {};
  const core: Core = {
    async run({ action, input }) {
      if (dev.actions && action in dev.actions) return dev.actions[action];
      const d = DEFAULTS[action];
      return d
        ? d(input as { appId?: string })
        : fail("UNAVAILABLE", `${action} has no answer in deplo-ext dev: add one to dev.json`);
    },
    can: async () => true,
    instance: async () => ({ url: publicUrl, name: "Deplo", locale: "en" }),
    frozen: async () => false,
    alert: async (a) => console.log(`alert: ${a.title}`),
  };
  const first = await buildProject(dir);
  const store = memoryHostStore();
  // The Extension Host process Deplo runs: workers in QuickJS, in a child the host starts again.
  const runtime = processRuntime();
  const host = createHost({
    core,
    store,
    runtime,
    sealer: sealer("deplo-ext dev"),
    deploVersion: first.manifest.compat.deploMin,
    egress: { privateAllowed: [], denied: [] },
  });
  const { slug } = await host.install(first.zip);
  if (dev.settings) await host.registry.writeSettings(slug, dev.settings);
  const ops = opsFor(
    host,
    {
      core,
      apps: async () => (dev.actions?.["apps.list"] as typeof APPS | undefined) ?? APPS,
      outbox: async () => [],
      activate: () => fail("UNAVAILABLE", "no accounts in dev"),
      sweep: async () => [],
      watch: async () => [],
      signInByLink: () => fail("UNAVAILABLE", "no accounts in dev"),
      sessions: { get: async () => null, put: async () => {}, del: async () => {} },
    },
    { brand: { name: "Deplo", logoUrl: null }, publicUrl },
  );
  return {
    ops,
    slug,
    stop: () => runtime.stop(),
    // A rebuild replaces the install; new permissions are taken as granted, as the author asked for them.
    async reload() {
      const r = await buildProject(dir);
      // The host takes only a newer version; a rebuild keeps it, so dev forgets the one it had.
      const had = JSON.parse((await store.get(`inst:${slug}`)) as string);
      await store.set(`inst:${slug}`, JSON.stringify({ ...had, version: "0.0.0" }));
      const i = await host.update(r.zip);
      if (i.pending) await host.confirm(i.slug);
    },
  };
}

const IGNORED = /(^|\/)(node_modules|dist|worker|\.git)(\/|$)|\.depx$/;

export async function runDev(dir: string): Promise<string> {
  const port = Number(process.env.PORT || 4400);
  const publicUrl = `http://localhost:${port}`;
  const d = await devOps(dir, publicUrl);
  const handle = front({
    ops: d.ops,
    deploUrl: publicUrl,
    publicUrl,
    secret: "deplo-ext dev only",
    brand: { name: "Deplo", logoUrl: null },
    devPerson: DEV_PERSON,
  });
  bun().serve({
    port,
    hostname: "localhost",
    fetch: (req, server) => handle(req, server.requestIP(req)?.address ?? "127.0.0.1"),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  watch(dir, { recursive: true }, (_e, file) => {
    if (!file || IGNORED.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        d.reload().then(
          () => console.log(`rebuilt after ${file}: reload the page`),
          (e: Error) => console.error(`build failed: ${e.message}`),
        ),
      200,
    );
  });
  setInterval(
    () => void d.ops.tick().catch((e: Error) => console.error(`tick: ${e.message}`)),
    60_000,
  );
  return `${d.slug} on ${publicUrl}, signed in as ${DEV_PERSON.name}; edits rebuild it`;
}
