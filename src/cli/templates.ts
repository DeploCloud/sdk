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

const worker = (
  slug: string,
  ui: boolean,
) => `// Bundled to ES2020 and run by Deplo in QuickJS: no Node APIs, no network, no npm at runtime.
// Deplo runs each manifest schedule as schedules[id], so the keys match the manifest ids.
export const schedules = {
  tick: (): string => "ok",
};
${
  ui
    ? `
// What a page calls: each one is named, with who may use it, under "actions" in the manifest.
export const functions = {
  "${slug}.hello": (): string => "Hello from my extension",
};
`
    : ""
}`;

const page = (slug: string, worker: boolean) =>
  worker
    ? `import { defineUI } from "@deplocloud/sdk/ui";

const heading = document.createElement("h1");
document.body.append(heading);

defineUI().then(async (ui) => {
  heading.textContent = await ui.call<string>("${slug}.hello");
});
`
    : `const heading = document.createElement("h1");
heading.textContent = "Hello from my extension";
document.body.append(heading);
`;

const STYLE = `body {
  margin: 0;
  padding: 16px;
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
  if (o.ui) {
    // Deplo shows a page to whoever may use one of the functions: with none, to nobody.
    manifest.actions = { [`${o.slug}.${o.worker ? "hello" : "open"}`]: "view" };
    manifest.ui = {
      entry: "dist/index.mjs",
      styles: "dist/style.css",
      pages: [{ path: "/", title: name }],
    };
  }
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
  if (o.worker) files["src/worker.ts"] = worker(o.slug, o.ui);
  if (o.ui) {
    files["src/ui.ts"] = page(o.slug, o.worker);
    files["src/style.css"] = STYLE;
  }
  return files;
}
