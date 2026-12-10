#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SLUG } from "../manifest/schema.js";
import { buildProject, buildToDisk } from "../package/build.js";
import { checkPackage } from "../package/check.js";
import { generateSigningKey, signDepx } from "../package/sign.js";
import { projectFiles } from "./templates.js";
import { VERSION } from "./version.js";
const HELP = `deplo-ext ${VERSION}

Usage:
  deplo-ext init <slug> [--no-ui] [--no-worker]   create a new extension in ./<slug>
  deplo-ext check [file.depx]                     run Deplo's install checks (signature excluded)
  deplo-ext build                                 build <slug>-<version>.depx
  deplo-ext keygen <name>                         write <name>.key (private) and print the public key
  deplo-ext sign <file.depx> <name>.key           sign a package offline, in place
  deplo-ext dev                                   run this extension on a local Extension Host (Bun)
  deplo-ext serve                                 run extensions beside a Deplo (Bun, see README)

Options:
  -h, --help       show this help
  -v, --version    show the version
`;
function init(slug, ui, worker) {
    if (!slug || !SLUG.test(slug))
        throw new Error("init needs a slug matching ^[a-z0-9][a-z0-9-]{2,47}$");
    if (!ui && !worker)
        throw new Error("an extension needs a UI, a worker or both");
    const root = resolve(slug);
    if (existsSync(root))
        throw new Error(`${root} already exists`);
    for (const [path, content] of Object.entries(projectFiles({ slug, ui, worker }))) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    }
    return `Created ${slug}/. Next: cd ${slug} && npm install && npx deplo-ext build`;
}
async function check(file) {
    const r = file
        ? checkPackage(new Uint8Array(readFileSync(file)))
        : await buildProject(process.cwd());
    const note = r.signed
        ? " (signature present, verified by Deplo only)"
        : " (unsigned: Deplo will mark it not verified)";
    return `${r.manifest.slug}@${r.manifest.version}: all checks passed${note}`;
}
async function main(argv) {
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
    if (values.version)
        return VERSION;
    if (values.help || !cmd)
        return HELP;
    if (cmd === "init")
        return init(arg, values.ui, values.worker);
    if (cmd === "check")
        return check(arg);
    if (cmd === "build") {
        const r = await buildToDisk(process.cwd());
        return `Built ${r.path} (${r.zip.length} bytes, ${r.files.size} files)`;
    }
    if (cmd === "keygen") {
        if (!arg)
            throw new Error("keygen needs a name");
        const k = generateSigningKey();
        writeFileSync(`${arg}.key`, k.privateKey, { mode: 0o600, flag: "wx" });
        return `Wrote ${arg}.key (keep it offline). Public key:\n${k.publicKey}`;
    }
    if (cmd === "sign") {
        const key = positionals[2];
        if (!arg || !key)
            throw new Error("sign needs a .depx and a .key");
        const signed = signDepx(new Uint8Array(readFileSync(arg)), readFileSync(key, "utf8"));
        writeFileSync(arg, signed);
        return `Signed ${arg}: ${checkPackage(signed).signed ? "signature present" : "no signature"}`;
    }
    if (cmd === "dev")
        return (await import("../serve/dev.js")).runDev(process.cwd());
    if (cmd === "serve")
        return (await import("../serve/index.js")).runServe(process.argv[1]);
    if (cmd === "__host") {
        await (await import("../serve/index.js")).runHostChild();
        return "";
    }
    throw new Error(`unknown command "${cmd}"\n\n${HELP}`);
}
main(process.argv.slice(2)).then((out) => out && console.log(out), (e) => {
    console.error(`deplo-ext: ${e.message}`);
    process.exitCode = 1;
});
