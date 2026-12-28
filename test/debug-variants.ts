import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { NEVER_GRANTED } from "../src/manifest/index.js";
import type { Manifest } from "../src/manifest/schema.js";
import { type CheckOptions, checksumsFile, signedPayload } from "../src/package/check.js";
import type { CheckName } from "../src/package/failure.js";
import { writeZip } from "../src/package/zip.js";
import { enc, patchCentral } from "./fixtures.js";

type Files = Map<string, Uint8Array>;

/** One deliberately wrong debug package, and the refusal it must get. */
export interface Variant {
  name: string;
  check: CheckName;
  reason: RegExp;
  manifest?: (m: Manifest & Record<string, unknown>) => void;
  /** Runs before checksums.sha256 is written; `ownChecksums` leaves writing it to this. */
  files?: (f: Files) => void;
  ownChecksums?: true;
  /** Runs after checksums.sha256 is written. */
  after?: (f: Files) => void;
  zip?: (z: Uint8Array) => void;
  options?: Partial<CheckOptions>;
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const otherKey = generateKeyPairSync("ed25519").privateKey;
const keyed = { publicKey };
const drop = (f: Files, dir: string) => {
  for (const k of [...f.keys()]) if (k.startsWith(`${dir}/`)) f.delete(k);
};

/** The package bytes and check options of a variant, built from the good package's files. */
export function buildVariant(base: Files, v: Variant): { zip: Uint8Array; options: CheckOptions } {
  const f = new Map(base);
  f.delete("checksums.sha256");
  if (v.manifest) {
    const m = JSON.parse(new TextDecoder().decode(f.get("manifest.json")));
    v.manifest(m);
    f.set("manifest.json", enc(JSON.stringify(m)));
  }
  v.files?.(f);
  if (!v.ownChecksums) f.set("checksums.sha256", enc(checksumsFile(f)));
  v.after?.(f);
  const zip = writeZip(f);
  v.zip?.(zip);
  return { zip, options: { deploVersion: "0.9.1", ...v.options } };
}

const manifest = (name: string, reason: RegExp, change: Variant["manifest"]): Variant => ({
  name,
  check: "manifest",
  reason,
  manifest: change,
});

export const variants: Variant[] = [
  // schema.ts: permissions
  manifest("an unknown permission", /unknown permission "apps.teleport"/, (m) => {
    m.permissions.push("apps.teleport");
  }),
  ...NEVER_GRANTED.map((c) =>
    manifest(`never-granted ${c} as a permission`, new RegExp(`"${c}" is never granted`), (m) => {
      m.permissions.push(c);
    }),
  ),
  ...NEVER_GRANTED.map((c) =>
    manifest(
      `never-granted ${c} guarding a function`,
      new RegExp(`"${c}" is never granted`),
      (m) => {
        (m.actions as Record<string, string>)["debug.ping"] = c;
      },
    ),
  ),
  manifest("a duplicate permission", /"apps.list" is listed twice/, (m) => {
    m.permissions.push("apps.list");
  }),
  manifest("a parametrized kind without its parameter", /"ui.slot" needs a parameter/, (m) => {
    m.permissions.push("ui.slot");
  }),
  manifest("a parameter on a plain permission", /"cron" takes no parameter/, (m) => {
    m.permissions.push("cron: daily");
  }),
  manifest("a net.fetch URL instead of a host", /is not a host name/, (m) => {
    m.permissions.push("net.fetch: https://example.org/hook");
  }),
  manifest(
    "a configurable destination on a non-url setting",
    /url setting named "greeting"/,
    (m) => {
      m.permissions.push("net.fetch.configurable: greeting");
    },
  ),
  manifest("an event Deplo does not have", /is not an event of Deplo/, (m) => {
    m.permissions.push("events.subscribe: app.teleported");
  }),
  manifest("a slot Deplo does not have", /is not a slot of Deplo/, (m) => {
    m.permissions.push("ui.slot: app.header");
  }),
  // schema.ts: slots and webhooks
  manifest("a slot without its permission", /needs both its slots entry and the/, (m) => {
    m.permissions = m.permissions.filter((p) => !p.startsWith("ui.slot"));
  }),
  manifest("a slot action on a function it lacks", /"debug.nothing" is not one of actions/, (m) => {
    m.slots?.["app.sidebar"]?.actions?.push({ label: "x", function: "debug.nothing" });
  }),
  manifest("a slot action on a page it lacks", /"\/nowhere" is not one of ui.pages/, (m) => {
    m.slots?.["app.sidebar"]?.actions?.push({ label: "x", page: "/nowhere" });
  }),
  manifest("a slot that is a page, without one", /needs the page it opens/, (m) => {
    delete m.slots?.["app.page"]?.page;
  }),
  manifest("more slot actions than fit", /takes at most 1 actions/, (m) => {
    m.slots?.["app.logs"]?.actions?.push({ label: "x", page: "/" });
  }),
  manifest("a slot of buttons with none", /needs an action/, (m) => {
    delete m.slots?.["overview.add"]?.actions;
  }),
  manifest("a slot title that does not fit", /takes at most 24 characters/, (m) => {
    if (m.slots?.["app.page"]) m.slots["app.page"].title = "x".repeat(25);
  }),
  manifest("a slot action that does not fit", /takes at most 32 characters/, (m) => {
    m.slots?.search?.actions?.push({ label: "x".repeat(33), page: "/" });
  }),
  manifest("a duplicate webhook", /webhook "incoming" is declared twice/, (m) => {
    m.webhooks?.push({ id: "incoming", label: "Again" });
  }),
  manifest("a webhook without a worker", /webhooks need a worker/, (m) => {
    delete m.worker;
  }),
  manifest("too many net.fetch destinations", /at most 5 outbound destinations/, (m) => {
    for (const h of ["a", "b", "c", "d"]) m.permissions.push(`net.fetch: ${h}.example.org`);
  }),
  // schema.ts: schedules
  manifest("schedules without cron", /schedules need the "cron" permission/, (m) => {
    m.permissions = m.permissions.filter((p) => p !== "cron");
  }),
  manifest("a duplicate schedule id", /schedule "suite" is declared twice/, (m) => {
    m.schedules?.push({ id: "suite", cron: "0 5 * * *" });
  }),
  manifest("a cron with seconds", /five-field cron expression/, (m) => {
    m.schedules = [{ id: "suite", cron: "*/10 * * * * *" }];
  }),
  // schema.ts: functions
  manifest(
    "a user permission without the ext.debug. prefix",
    /must start with "ext.debug."/,
    (m) => {
      const [first] = m.user_permissions ?? [];
      if (first) first.name = "ext.other.inspect_app";
    },
  ),
  manifest("a duplicate user permission", /"ext.debug.inspect_app" is declared twice/, (m) => {
    const [first] = m.user_permissions ?? [];
    if (first) m.user_permissions?.push({ ...first });
  }),
  manifest("a wildcard user permission", /must be ext.<slug>.<function>/, (m) => {
    const [first] = m.user_permissions ?? [];
    if (first) first.name = "ext.debug.*";
  }),
  manifest("a function guarded by nothing real", /neither a declared user permission/, (m) => {
    (m.actions as Record<string, string>)["debug.ping"] = "ext.debug.nothing";
  }),
  ...(
    [
      [
        "a resource field that is not an identifier",
        /must be a plain identifier/,
        { app: "app-id" },
      ],
      [
        "a resource with two kinds",
        /exactly one of app, database, project/,
        { app: "appId", project: "projectId" },
      ],
      ["a resource of an unknown kind", /Unrecognized key: "server"/, { server: "serverId" }],
    ] as const
  ).map(([name, reason, resource]) =>
    manifest(name, reason, (m) => {
      (m.actions as Record<string, unknown>)["debug.inspect_app"] = {
        permission: "ext.debug.inspect_app",
        resource,
      };
    }),
  ),
  manifest(
    "a resource on a Deplo capability",
    /guarded by a Deplo capability names no resource/,
    (m) => {
      (m.actions as Record<string, unknown>)["debug.ping"] = {
        permission: "view",
        resource: { app: "appId" },
      };
    },
  ),
  manifest(
    "a resource on a team-reach permission",
    /has reach "team": only reach "resource"/,
    (m) => {
      (m.actions as Record<string, unknown>)["debug.report"] = {
        permission: "ext.debug.read_report",
        resource: { app: "appId" },
      };
    },
  ),
  // schema.ts: identity and shape
  manifest("deploMax lower than deploMin", /deploMax is lower than deploMin/, (m) => {
    m.compat.deploMax = "0.8.0";
  }),
  manifest("provides", /provides is not supported/, (m) => {
    (m as Record<string, unknown>).provides = [];
  }),
  manifest("neither ui nor worker", /needs ui, worker or both/, (m) => {
    delete (m as Partial<Manifest>).ui;
    delete (m as Partial<Manifest>).worker;
  }),
  manifest("a bad slug", /slug: must match/, (m) => {
    m.slug = "Debug";
  }),
  manifest("a version that is not strict semver", /version: must be MAJOR.MINOR.PATCH/, (m) => {
    m.version = "0.1";
  }),
  manifest("a ui entry outside dist/", /ui.entry: must be a file path inside dist\//, (m) => {
    if (m.ui) m.ui.entry = "worker/index.mjs";
  }),
  manifest("a ui icon escaping static/", /ui.icon: must be a file path inside static\//, (m) => {
    if (m.ui) m.ui.icon = "static/../manifest.json";
  }),
  manifest("a worker entry outside worker/", /worker.entry: must be a file path inside/, (m) => {
    if (m.worker) m.worker.entry = "dist/index.mjs";
  }),
  manifest("timeoutMs over 10000", /worker.timeoutMs: Too big/, (m) => {
    if (m.worker) m.worker.timeoutMs = 10_001;
  }),
  manifest("memoryLimitMb over 64", /worker.memoryLimitMb: Too big/, (m) => {
    if (m.worker) m.worker.memoryLimitMb = 65;
  }),
  manifest("a storage quota over 100 MB", /storage.quotaMb: Too big/, (m) => {
    if (m.storage) m.storage.quotaMb = 101;
  }),
  manifest("an instance action", /"teams.suspend" is only for an extension of the/, (m) => {
    m.permissions.push("teams.suspend");
  }),
  manifest("a public webhook", /a public webhook is only for an extension of/, (m) => {
    m.webhooks?.push({ id: "open", label: "Open", public: true });
  }),
  manifest("an instance page for nobody", /an instance page needs a function/, (m) => {
    for (const p of m.user_permissions ?? []) if (p.reach === "instance") p.reach = "team";
    m.ui?.pages?.push({ path: "/staff", title: "Staff", area: "instance" });
  }),
  manifest("a page of the team and of the instance", /page "\/" is declared twice/, (m) => {
    m.ui?.pages?.push({ path: "/", title: "Staff", area: "instance" });
  }),
  manifest("a slot action on an instance page", /"\/staff" is an instance page/, (m) => {
    m.ui?.pages?.push({ path: "/staff", title: "Staff", area: "instance" });
    m.slots?.["app.sidebar"]?.actions?.push({ label: "x", page: "/staff" });
  }),
  manifest("a storage quota over 1024 MB", /storage.quotaMb: Too big: expected/, (m) => {
    m.profile = "hosting";
    if (m.storage) m.storage.quotaMb = 1025;
  }),
  manifest("an unknown field", /Unrecognized key: "colour"/, (m) => {
    m.colour = "red";
  }),

  // check.ts 1: size
  {
    name: "an archive over 5 MB",
    check: "size",
    reason: /the archive is .* over 5 MB/,
    files: (f) => f.set("static/noise.png", randomBytes(5.5 * 1024 * 1024)),
  },
  {
    name: "more than 100 files",
    check: "size",
    reason: /files, over the limit of 100/,
    files: (f) => {
      for (let i = 0; i < 100; i++) f.set(`static/f${i}.json`, enc(`{"i":${i}}`));
    },
  },
  {
    name: "over 15 MB unpacked",
    check: "size",
    reason: /unpacked size .* over 15 MB/,
    files: (f) => f.set("static/zeros.json", new Uint8Array(16 * 1024 * 1024)),
  },
  {
    name: "a compression ratio over 10:1",
    check: "size",
    reason: /compression ratio over 10:1/,
    files: (f) => f.set("static/zeros.json", new Uint8Array(400 * 1024)),
  },
  {
    name: "dist/ over 1.5 MB",
    check: "size",
    reason: /dist\/ is .* over 1.5 MB/,
    files: (f) => f.set("dist/noise.mjs", randomBytes(1.6 * 1024 * 1024)),
  },
  {
    name: "manifest.json over 64 KB",
    check: "size",
    reason: /manifest.json is over 64 KB/,
    manifest: (m) => {
      m.description = randomBytes(40 * 1024).toString("hex");
    },
  },
  {
    name: "a static file over 512 KB",
    check: "size",
    reason: /"static\/noise.png" is over 512 KB/,
    files: (f) => f.set("static/noise.png", randomBytes(600 * 1024)),
  },
  {
    name: "a locale over 512 KB",
    check: "size",
    reason: /"locales\/it.json" is over 512 KB/,
    files: (f) =>
      f.set(
        "locales/it.json",
        enc(JSON.stringify({ "ui.big": randomBytes(600 * 1024).toString("hex") })),
      ),
  },

  // check.ts 2: paths
  {
    name: "a ../ path",
    check: "paths",
    reason: /unsafe path "dist\/..\/evil.mjs"/,
    files: (f) => f.set("dist/../evil.mjs", enc("x")),
  },
  {
    name: "a symlink",
    check: "paths",
    reason: /"static\/icon.svg" is a symlink/,
    zip: (z) =>
      patchCentral(z, "static/icon.svg", (v, at) => {
        v.setUint8(at + 5, 3);
        v.setUint32(at + 38, 0o120777 << 16, true);
      }),
  },
  {
    name: "a path too long for a disk",
    check: "paths",
    reason: /is too long a path/,
    files: (f) => f.set(`dist/${"a".repeat(256)}.mjs`, enc("x")),
  },
  {
    name: "a file that is also a folder",
    check: "paths",
    reason: /"dist\/a" is both a file and a folder/,
    files: (f) => f.set("dist/a", enc("x")).set("dist/a/b.mjs", enc("x")),
  },
  {
    name: "the same path twice",
    check: "paths",
    reason: /"static\/a.json" appears twice/,
    files: (f) => {
      f.set("static/a.json", enc("{}"));
      f.set("static/b.json", enc("{}"));
    },
    zip: (z) => patchCentral(z, "static/b.json", (_, at) => z.set(enc("static/a.json"), at + 46)),
  },
  {
    name: "a file outside the .depx layout",
    check: "paths",
    reason: /"notes.txt" is outside the .depx layout/,
    files: (f) => f.set("notes.txt", enc("x")),
  },
  {
    name: "a locale that is not a Deplo language",
    check: "paths",
    reason:
      /"locales\/pt.json" is not locales\/<lang>.json, <lang> one of en, it, es, de, fr, pt-BR/,
    files: (f) => f.set("locales/pt.json", enc("{}")),
  },

  // check.ts 3: checksums
  {
    name: "no checksums.sha256",
    check: "checksums",
    reason: /checksums.sha256 is missing/,
    ownChecksums: true,
  },
  {
    name: "checksums.sha256 that is not UTF-8",
    check: "checksums",
    reason: /checksums.sha256 is not valid UTF-8/,
    ownChecksums: true,
    files: (f) => f.set("checksums.sha256", new Uint8Array([0xff, 0xfe])),
  },
  {
    name: "a malformed checksum line",
    check: "checksums",
    reason: /malformed line in checksums.sha256/,
    ownChecksums: true,
    files: (f) => f.set("checksums.sha256", enc("not a checksum\n")),
  },
  {
    name: "a file listed twice",
    check: "checksums",
    reason: /"manifest.json" is listed twice/,
    ownChecksums: true,
    files: (f) => {
      const line = checksumsFile(f)
        .split("\n")
        .find((l) => l.endsWith("  manifest.json"));
      f.set("checksums.sha256", enc(`${checksumsFile(f)}${line}\n`));
    },
  },
  {
    name: "a file missing from checksums.sha256",
    check: "checksums",
    reason: /"worker\/index.mjs" is not listed in checksums.sha256/,
    ownChecksums: true,
    files: (f) => {
      const lines = checksumsFile(f).split("\n");
      f.set(
        "checksums.sha256",
        enc(lines.filter((l) => !l.endsWith("worker/index.mjs")).join("\n")),
      );
    },
  },
  {
    name: "a bad checksum",
    check: "checksums",
    reason: /"worker\/index.mjs" does not match its checksum/,
    after: (f) => f.set("worker/index.mjs", enc("export const tampered = true;\n")),
  },
  {
    name: "a listed file that is missing",
    check: "checksums",
    reason: /"static\/icon.svg" is listed in checksums.sha256 but missing/,
    after: (f) => f.delete("static/icon.svg"),
  },

  // check.ts 4: signature
  {
    name: "a signature from another key",
    check: "signature",
    reason: /does not match the marketplace key/,
    after: (f) => f.set("signature.sig", sign(null, signedPayload(f), otherKey)),
    options: keyed,
  },
  {
    name: "a signature without manifest.json",
    check: "signature",
    reason: /signature.sig is present but manifest.json is missing/,
    files: (f) => f.delete("manifest.json"),
    after: (f) => f.set("signature.sig", sign(null, signedPayload(f), privateKey)),
    options: keyed,
  },

  // check.ts 5: manifest
  {
    name: "no manifest.json",
    check: "manifest",
    reason: /^manifest.json is missing$/,
    files: (f) => f.delete("manifest.json"),
  },
  {
    name: "manifest.json that is not JSON",
    check: "manifest",
    reason: /manifest.json is not valid UTF-8 JSON/,
    files: (f) => f.set("manifest.json", enc("{")),
  },
  {
    name: "a Deplo older than deploMin",
    check: "manifest",
    reason: /needs Deplo 0.9.0 or later, this is 0.8.0/,
    options: { deploVersion: "0.8.0" },
  },
  {
    name: "a Deplo newer than deploMax",
    check: "manifest",
    reason: /supports Deplo up to 0.9.5, this is 1.0.0/,
    manifest: (m) => {
      m.compat.deploMax = "0.9.5";
    },
    options: { deploVersion: "1.0.0" },
  },
  {
    name: "neither dist/ nor worker/ files",
    check: "manifest",
    reason: /the package has neither dist\/ nor worker\//,
    files: (f) => {
      drop(f, "dist");
      drop(f, "worker");
    },
  },
  {
    name: "a ui with an empty dist/",
    check: "manifest",
    reason: /ui is declared but dist\/ is empty/,
    files: (f) => drop(f, "dist"),
  },
  {
    name: "dist/ without a ui",
    check: "manifest",
    reason: /dist\/ needs a ui section/,
    manifest: (m) => {
      delete (m as Partial<Manifest>).ui;
      delete m.slots;
      m.permissions = m.permissions.filter((p) => !p.startsWith("ui.slot"));
    },
  },
  {
    name: "a worker with an empty worker/",
    check: "manifest",
    reason: /worker is declared but worker\/ is empty/,
    files: (f) => drop(f, "worker"),
  },
  {
    name: "worker/ without a worker",
    check: "manifest",
    reason: /worker\/ needs a worker section/,
    manifest: (m) => {
      delete (m as Partial<Manifest>).worker;
      delete m.webhooks;
    },
  },
  ...dbVariants(),
  locale("an array", /locales\/it.json is not a JSON object/, () => ["Debug"]),
  locale("a value that is not a string", /locales\/it.json: "ui.run" is not a string/, (l) => ({
    ...l,
    "ui.run": { label: "Esegui" },
  })),
  locale(
    "a key the manifest does not have",
    /locales\/it.json: "settings.missing.label" is not a text of the manifest or a ui.\* key/,
    (l) => ({ ...l, "settings.missing.label": "Mancante" }),
  ),
  {
    name: "a declared file that is not in the package",
    check: "manifest",
    reason: /"static\/icon.svg" is declared but not in the package/,
    files: (f) => f.delete("static/icon.svg"),
  },

  // check.ts 6: static
  staticFile(
    "a GIF",
    "static/logo.gif",
    "GIF89a",
    /"static\/logo.gif" is not a PNG, WebP, JPEG, SVG, WOFF2 or JSON file/,
  ),
  ...(
    [
      ["png", "PNG", "<svg/>"],
      ["jpg", "JPEG", "\x89PNG"],
      ["jpeg", "JPEG", "GIF89a"],
      ["webp", "WebP", "RIFF0000WAVE"],
      ["woff2", "WOFF2", "wOFF"],
      ["json", "JSON", "{"],
      ["svg", "SVG", "<html><svg/></html>"],
    ] as const
  ).map(([ext, type, body]) =>
    staticFile(
      `a ${type} that is not one`,
      `static/logo.${ext}`,
      body,
      new RegExp(`"static/logo.${ext}" is not really ${type}:`),
    ),
  ),
  ...(
    [
      ["a script", "<svg><script>alert(1)</script></svg>", "a <script>"],
      ["a namespaced script", "<svg><h:script xmlns:h='x'/></svg>", "a <script>"],
      ["an event handler", "<svg onload='alert(1)'/>", "an event handler \\(onload\\)"],
      ["foreignObject", "<svg><foreignObject/></svg>", "a <foreignObject>"],
      [
        "an external href",
        "<svg><a href='https://example.org'/></svg>",
        "an external link \\(href\\)",
      ],
      [
        "an external xlink:href",
        "<svg><image xlink:href='logo.png'/></svg>",
        "an external link \\(xlink:href\\)",
      ],
      [
        "an external url()",
        "<svg style='fill:url(http://x/y)'/>",
        "an external link \\(url\\(\\)\\)",
      ],
      [
        "an @import",
        "<svg><style>@import 'x.css';</style></svg>",
        "an external link \\(@import\\)",
      ],
      [
        "an entity declaration",
        "<!DOCTYPE svg [<!ENTITY s '><svg>'>]><svg>&s;</svg>",
        "an <!ENTITY> or <!ATTLIST> declaration",
      ],
    ] as const
  ).map(([name, body, why]) =>
    staticFile(
      `an SVG with ${name}`,
      "static/icon.svg",
      body,
      new RegExp(`"static/icon.svg" is an SVG with ${why}`),
    ),
  ),

  // check.ts 7: code
  code("eval in the worker", "worker/index.mjs", (js) => `${js};eval("1")`, "eval"),
  code(
    "new Function in the page",
    "dist/index.mjs",
    (js) => `${js};new Function("")`,
    "new Function",
  ),
  code(
    "a remote import in the page",
    "dist/index.mjs",
    (js) => `import "https://example.org/x.mjs";${js}`,
    'a remote import \\("https://example.org/x.mjs"\\)',
  ),
];

/** The debug package with its built `path` rewritten, refused in check 7. */
function code(name: string, path: string, edit: (js: string) => string, why: string): Variant {
  return {
    name,
    check: "code",
    reason: new RegExp(`"${path}" uses ${why}`),
    files: (f) => f.set(path, enc(edit(new TextDecoder().decode(f.get(path))))),
  };
}

/** The debug package with one static/ file set to `body`, refused in check 6. */
function staticFile(name: string, path: string, body: string, reason: RegExp): Variant {
  return {
    name,
    check: "static",
    reason,
    files: (f) => f.set(path, enc(body)),
  };
}

const literals = (src: string) =>
  [
    ...src
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g),
  ].map((m) => m[2] as string);
const isMessage = (s: string) => /[a-z] [a-z]/i.test(s.replace(/\$\{[^}]*\}/g, "x"));
const pattern = (s: string) =>
  new RegExp(
    s
      .split(/\$\{[^}]*\}/)
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".+"),
  );
const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

/** Every refusal message in schema.ts and in check.ts's Failures, with the check that gives it. */
export function refusalRules(): { check: CheckName; text: string; pattern: RegExp }[] {
  const schema = [...literals(source("manifest/schema.ts")), ...literals(source("manifest/db.ts"))]
    .filter(isMessage)
    .map((text) => ({ check: "manifest" as CheckName, text }));
  const check = source("package/check.ts")
    .split("new Failure(")
    .slice(1)
    .flatMap((call) => {
      const [name = "", ...rest] = literals(call.slice(0, call.indexOf(");")));
      return rest.filter(isMessage).map((text) => ({ check: name as CheckName, text }));
    });
  return [...schema, ...check].map((r) => ({ ...r, pattern: pattern(r.text) }));
}

/** The debug package's locales/it.json changed one way, refused in check 5. */
function locale(
  name: string,
  reason: RegExp,
  change: (l: Record<string, unknown>) => unknown,
): Variant {
  return {
    name: `locales/it.json with ${name}`,
    check: "manifest",
    reason,
    files: (f) => {
      const l = JSON.parse(new TextDecoder().decode(f.get("locales/it.json")));
      f.set("locales/it.json", enc(JSON.stringify(change(l))));
    },
  };
}

/** A db/schema.json broken one way, refused in check 5 with the reason in its message. */
function db(name: string, reason: RegExp, change: (s: DbSchemaJson) => void): Variant {
  return {
    name: `db/schema.json with ${name}`,
    check: "manifest",
    reason,
    files: (f) => {
      const s = JSON.parse(new TextDecoder().decode(f.get("db/schema.json")));
      change(s);
      f.set("db/schema.json", enc(JSON.stringify(s)));
    },
  };
}

type DbSchemaJson = { tables: Record<string, Record<string, unknown>> } & Record<string, unknown>;
const probes = (s: DbSchemaJson) =>
  s.tables.probes as { columns: Record<string, Record<string, unknown>> } & Record<string, unknown>;

function dbVariants(): Variant[] {
  const many = <T>(n: number, make: (i: number) => [string, T]) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));
  return [
    {
      name: "db/schema.json that is not JSON",
      check: "manifest",
      reason: /db\/schema.json is not valid UTF-8 JSON/,
      files: (f) => f.set("db/schema.json", enc("{")),
    },
    db(
      "a jsonb column",
      /db\/schema.json: tables.probes.columns.note.type: Invalid option/,
      (s) => {
        probes(s).columns.note = { type: "jsonb" };
      },
    ),
    db("the reserved kv table", /"kv" is reserved for Deplo/, (s) => {
      s.tables.kv = s.tables.probes as Record<string, unknown>;
    }),
    db("a bad table name", /must match \^\[a-z\]/, (s) => {
      s.tables.Probes = s.tables.probes as Record<string, unknown>;
    }),
    db("a system column", /"xmin" is a Postgres system column/, (s) => {
      probes(s).columns.xmin = { type: "integer" };
    }),
    db("a default of the wrong type", /default is not a literal of the column type/, (s) => {
      probes(s).columns.attempts = { type: "integer", default: "one" };
    }),
    db("a primary key on a missing column", /"uid" is not a column/, (s) => {
      probes(s).primaryKey = ["uid"];
    }),
    db("a column listed twice in the primary key", /"id" is listed twice/, (s) => {
      probes(s).primaryKey = ["id", "id"];
    }),
    db("a nullable primary key", /primary key column "note" cannot be nullable/, (s) => {
      probes(s).primaryKey = ["note"];
    }),
    db("the same index twice", /the same index is declared twice/, (s) => {
      probes(s).indexes = [["created_at"], ["created_at"]];
    }),
    db("a table without columns", /needs at least one column/, (s) => {
      probes(s).columns = {};
    }),
    db("too many columns", /at most 64 columns/, (s) => {
      probes(s).columns = many(65, (i) => [`c${i}`, { type: "text", nullable: true }]);
      probes(s).columns.id = { type: "text" };
    }),
    db("too many tables", /at most 32 tables/, (s) => {
      s.tables = many(33, (i) => [`t${i}`, probes(s)]);
    }),
    db("too many indexes", /tables.probes.indexes: Too big/, (s) => {
      const cols = ["id", "attempts", "bytes", "ok", "score", "note", "created_at"];
      probes(s).indexes = [...cols.map((c) => [c]), ["id", "ok"], ["ok", "id"]];
    }),
    db("an unknown field", /Unrecognized key: "views"/, (s) => {
      s.views = {};
    }),
  ];
}
