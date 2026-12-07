#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SLUG } from "../manifest/schema.js";
import { buildProject, buildToDisk } from "../package/build.js";
import { checkPackage } from "../package/check.js";
import { projectFiles } from "./templates.js";
import { VERSION } from "./version.js";

const HELP = `deplo-ext ${VERSION}

Usage:
  deplo-ext init <slug> [--no-ui] [--no-worker]   create a new extension in ./<slug>
  deplo-ext check [file.depx]                     run Deplo's install checks (signature excluded)
  deplo-ext build                                 build <slug>-<version>.depx

Options:
  -h, --help       show this help
  -v, --version    show the version
`;

function init(slug: string | undefined, ui: boolean, worker: boolean): string {
  if (!slug || !SLUG.test(slug))
    throw new Error("init needs a slug matching ^[a-z0-9][a-z0-9-]{2,47}$");
  if (!ui && !worker) throw new Error("an extension needs a UI, a worker or both");
  const root = resolve(slug);
  if (existsSync(root)) throw new Error(`${root} already exists`);
  for (const [path, content] of Object.entries(projectFiles({ slug, ui, worker }))) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return `Created ${slug}/. Next: cd ${slug} && npm install && npx deplo-ext build`;
}

async function check(file: string | undefined): Promise<string> {
  const r = file
    ? checkPackage(new Uint8Array(readFileSync(file)))
    : await buildProject(process.cwd());
  const note = r.signed
    ? " (signature present, verified by Deplo only)"
    : " (unsigned: Deplo will mark it not verified)";
  return `${r.manifest.slug}@${r.manifest.version}: all checks passed${note}`;
}

async function main(argv: string[]): Promise<string> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      ui: { type: "boolean", default: true },
      worker: { type: "boolean", default: true },
    },
  });
  const [cmd, arg] = positionals;
  if (values.version) return VERSION;
  if (values.help || !cmd) return HELP;
  if (cmd === "init") return init(arg, values.ui as boolean, values.worker as boolean);
  if (cmd === "check") return check(arg);
  if (cmd === "build") {
    const r = await buildToDisk(process.cwd());
    return `Built ${r.path} (${r.zip.length} bytes, ${r.files.size} files)`;
  }
  throw new Error(`unknown command "${cmd}"\n\n${HELP}`);
}

main(process.argv.slice(2)).then(
  (out) => console.log(out),
  (e: Error) => {
    console.error(`deplo-ext: ${e.message}`);
    process.exitCode = 1;
  },
);
