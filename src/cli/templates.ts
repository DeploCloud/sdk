// Optional peer of the SDK, so Deplo never installs its native binary; extensions need it to build.
const ROLLDOWN = "1.5.1";

export interface InitOptions {
  slug: string;
  ui: boolean;
  worker: boolean;
  sdkVersion: string;
}

const title = (slug: string) =>
  slug.replace(
    /(^|-)([a-z0-9])/g,
    (_, dash: string, c: string) => (dash ? " " : "") + c.toUpperCase(),
  );

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

const WORKER = `// Bundled to ES2020 and run by Deplo in QuickJS: no Node APIs, no network, no npm at runtime.
// Deplo runs each manifest schedule as schedules[id], so the keys match the manifest ids.
export const schedules = {
  tick: (): string => "ok",
};
`;

const UI = `const heading = document.createElement("h1");
heading.textContent = "Hello from my extension";
document.body.append(heading);
`;

const STYLE = `body {
  margin: 0;
  padding: 16px;
  font-family: system-ui, sans-serif;
  background: var(--background);
  color: var(--foreground);
}
`;

/** The files of a new extension project, by path. */
export function projectFiles(o: InitOptions): Record<string, string> {
  const name = title(o.slug);
  const manifest: Record<string, unknown> = {
    schemaVersion: 1,
    slug: o.slug,
    name,
    description: `${name} for Deplo.`,
    version: "0.1.0",
    author: { name: "Your name" },
    license: "MIT",
    compat: { apiVersion: "v1", deploMin: "0.9.0", deploMax: null },
    permissions: o.worker ? ["cron"] : [],
  };
  if (o.worker) manifest.schedules = [{ id: "tick", cron: "*/5 * * * *" }];
  if (o.ui)
    manifest.ui = {
      entry: "dist/index.mjs",
      styles: "dist/style.css",
      pages: [{ path: "/", title: name }],
    };
  if (o.worker) manifest.worker = { entry: "worker/index.mjs", runtime: "quickjs" };

  const files: Record<string, string> = {
    "manifest.json": json(manifest),
    "package.json": json({
      name: o.slug,
      private: true,
      type: "module",
      scripts: {
        dev: "deplo-ext dev",
        build: "deplo-ext build",
        pack: "deplo-ext pack",
        check: "deplo-ext check",
      },
      devDependencies: { "@deplocloud/sdk": `^${o.sdkVersion}`, rolldown: `^${ROLLDOWN}` },
    }),
    "tsconfig.json": json({
      compilerOptions: {
        target: "ES2020",
        module: "ESNext",
        moduleResolution: "Bundler",
        lib: ["ES2020", "DOM"],
        strict: true,
        noEmit: true,
      },
      include: ["src"],
    }),
    ".gitignore": "node_modules\ndist\nworker\n*.depx\n",
  };
  if (o.worker) files["src/worker.ts"] = WORKER;
  if (o.ui) {
    files["src/ui.ts"] = UI;
    files["src/style.css"] = STYLE;
  }
  return files;
}
