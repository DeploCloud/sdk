import { VERSION } from "./version.js";

export interface InitOptions {
  slug: string;
  ui: boolean;
  worker: boolean;
}

const title = (slug: string) =>
  slug.replace(/(^|-)([a-z0-9])/g, (_, s: string, c: string) => (s ? " " : "") + c.toUpperCase());

function manifest(o: InitOptions): string {
  const m: Record<string, unknown> = {
    schemaVersion: 1,
    slug: o.slug,
    name: title(o.slug),
    description: `${title(o.slug)} for Deplo.`,
    version: "0.1.0",
    author: { name: "Your name" },
    license: "MIT",
    compat: { apiVersion: "v1", deploMin: "0.9.0-0", deploMax: null },
    permissions: ["apps.list", ...(o.worker ? ["cron"] : [])],
  };
  if (o.worker && o.ui) m.actions = { "apps.down": "view" };
  if (o.worker) m.schedules = [{ id: "tick", cron: "*/5 * * * *" }];
  if (o.ui)
    m.ui = {
      entry: "dist/index.mjs",
      styles: "dist/style.css",
      pages: [{ path: "/", title: title(o.slug) }],
    };
  if (o.worker)
    m.worker = {
      entry: "worker/index.mjs",
      runtime: "quickjs",
      timeoutMs: 10000,
      memoryLimitMb: 32,
    };
  return `${JSON.stringify(m, null, 2)}\n`;
}

const worker = (ui: boolean) => `import { defineWorker, deplo } from "@deplocloud/sdk";

const down = async () =>
  (await deplo.apps.list({ limit: 50 })).filter((a) => a.status === "error");

export default defineWorker({${
  ui
    ? `
  // What the page may call; the manifest's actions map each to a permission.
  functions: { "apps.down": down },`
    : ""
}
  onSchedule: {
    async tick() {
      return { down: (await down()).length };
    },
  },
});
`;

// A page reaches Deplo only through the worker's functions.
const ui = (worker: boolean) =>
  worker
    ? `import type { App } from "@deplocloud/sdk";
import { defineUI } from "@deplocloud/sdk/ui";

defineUI({
  async mount(root, ui) {
    const down = await ui.fn<App[]>("apps.down");
    root.textContent = down.length
      ? \`Down: \${down.map((a) => a.name).join(", ")}\`
      : \`All apps are up, \${ui.user.name}.\`;
  },
});
`
    : `import { defineUI } from "@deplocloud/sdk/ui";

defineUI({
  mount(root, ui) {
    root.textContent = \`Hello, \${ui.user.name}.\`;
  },
});
`;

const STYLE = `body {
  margin: 0;
  padding: 16px;
  font-family: var(--font-sans, system-ui, sans-serif);
  background: var(--background);
  color: var(--foreground);
}
`;

const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: "ES2020",
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ES2020", "DOM"],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    },
    include: ["src"],
  },
  null,
  2,
)}\n`;

export function projectFiles(o: InitOptions): Record<string, string> {
  const files: Record<string, string> = {
    "manifest.json": manifest(o),
    "package.json": `${JSON.stringify(
      {
        name: o.slug,
        private: true,
        type: "module",
        scripts: { check: "deplo-ext check", build: "deplo-ext build", typecheck: "tsc" },
        devDependencies: { "@deplocloud/sdk": `^${VERSION}`, typescript: "^7.0.2" },
      },
      null,
      2,
    )}\n`,
    "tsconfig.json": TSCONFIG,
    ".gitignore": "node_modules\n*.depx\n",
  };
  if (o.worker) files["src/worker.ts"] = worker(o.ui);
  if (o.ui) {
    files["src/ui.ts"] = ui(o.worker);
    files["src/style.css"] = STYLE;
  }
  return files;
}
