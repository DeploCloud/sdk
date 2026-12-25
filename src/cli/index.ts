#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  buildProject,
  checkFile,
  describe,
  init,
  packageName,
  packProject,
  readManifest,
  readUnnamed,
  signFile,
} from "./commands.js";
import { dev } from "./dev.js";

// package.json sits two levels above both src/cli and dist/cli.
const VERSION: string = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

const HELP = `deplo-ext ${VERSION}

Usage:
  deplo-ext init <slug> [--no-ui] [--no-worker]   create a minimal extension in ./<slug>
  deplo-ext build                                 bundle src/ into worker/ and dist/
  deplo-ext dev [--port 4400]                     try it in a browser against a stand-in for Deplo
  deplo-ext pack                                  write <slug>-<version>.depx and check it
  deplo-ext check [file.depx]                     run the install checks on a package
      --deplo <version>       also check compat against this Deplo version
      --public-key <file>     verify signature.sig with this Ed25519 PEM key
  deplo-ext sign <file.depx> --key-file <file>    sign a package with this Ed25519 PEM private key

Options:
  -h, --help       show this help
  -v, --version    show the version
`;

async function main(argv: string[], cwd: string): Promise<{ out: string; ok: boolean }> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      ui: { type: "boolean", default: true },
      worker: { type: "boolean", default: true },
      deplo: { type: "string" },
      "public-key": { type: "string" },
      "key-file": { type: "string" },
      port: { type: "string", default: "4400" },
    },
  });
  const [cmd, arg] = positionals;
  if (values.version) return { out: VERSION, ok: true };
  if (values.help || !cmd) return { out: HELP, ok: true };
  if (cmd === "init") return { out: init(cwd, arg, values.ui, values.worker, VERSION), ok: true };
  if (cmd === "build") return { out: await buildProject(cwd), ok: true };
  if (cmd === "dev") {
    const { url } = await dev(cwd, Number(values.port));
    return { out: `${url}\nReload the page after a change. Stop with Ctrl+C.`, ok: true };
  }
  if (cmd === "pack") {
    const { path, result } = packProject(cwd);
    return {
      out: result.ok ? `Wrote ${path}\n${describe(result)}` : describe(result),
      ok: result.ok,
    };
  }
  if (cmd === "check") {
    const file = resolve(cwd, arg ?? packageName(readManifest(cwd)));
    const keyFile = values["public-key"];
    const key = keyFile && readUnnamed(resolve(cwd, keyFile), "the --public-key file").toString();
    const result = checkFile(file, values.deplo ?? null, key || undefined);
    return { out: describe(result), ok: result.ok };
  }
  if (cmd === "sign") {
    if (!arg) throw new Error("sign needs a .depx file");
    const keyFile = values["key-file"];
    if (!keyFile) throw new Error("sign needs --key-file <file>, the path of the private key");
    return { out: describe(signFile(resolve(cwd, arg), resolve(cwd, keyFile))), ok: true };
  }
  // Not repeated: it may be a key.
  throw new Error(`unknown command\n\n${HELP}`);
}

main(process.argv.slice(2), process.cwd()).then(
  ({ out, ok }) => {
    (ok ? console.log : console.error)(out);
    if (!ok) process.exitCode = 1;
  },
  (e: Error) => {
    // parseArgs repeats an argument it does not know, which may be a key pasted on the command line.
    const message = e.message.replace(/-----BEGIN[\s\S]*/, "[a PEM block]");
    console.error(`deplo-ext: ${message}`);
    process.exitCode = 1;
  },
);
