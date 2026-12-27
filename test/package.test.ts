import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import {
  checkPackage,
  checksumsFile,
  LIMITS,
  signedPayload,
  signPackage,
} from "../src/package/index.js";
import { writeZip } from "../src/package/zip.js";
import { depx, enc, exampleFiles, exampleManifest, patchCentral } from "./fixtures.js";

const opts = { deploVersion: "0.9.1" };
const failure = (zip: Uint8Array, o: Parameters<typeof checkPackage>[1] = opts) => {
  const r = checkPackage(zip, o);
  if (r.ok) throw new Error("expected the checks to fail");
  return r;
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");

function signed(files = exampleFiles(), key = privateKey): Uint8Array {
  const all = new Map(files);
  all.set("checksums.sha256", enc(checksumsFile(all)));
  all.set("signature.sig", new Uint8Array(sign(null, signedPayload(all), key)));
  return writeZip(all);
}

test("a valid unsigned package passes, not verified, with its file list", () => {
  const r = checkPackage(depx(), opts);
  expect(r).toMatchObject({ ok: true, verified: false });
  if (!r.ok) return;
  expect(r.manifest.slug).toBe("uptime");
  expect(r.files).toEqual([
    "checksums.sha256",
    "dist/index.mjs",
    "dist/style.css",
    "manifest.json",
    "static/icon.svg",
    "worker/index.mjs",
  ]);
  expect(new TextDecoder().decode(r.contents.get("worker/index.mjs"))).toContain("check");
});

describe("1. size", () => {
  test("a compression ratio over 10:1 is refused before inflating", () => {
    const files = exampleFiles();
    files.set("static/zeros.json", new Uint8Array(400 * 1024));
    expect(failure(depx(files))).toMatchObject({
      check: "size",
      message: expect.stringMatching(/ratio/),
    });
  });

  test("an entry that inflates past its declared size is caught", () => {
    const files = exampleFiles();
    files.set("static/data.json", enc("x".repeat(1000)));
    const zip = depx(files);
    patchCentral(zip, "static/data.json", (v, at) => v.setUint32(at + 24, 10, true));
    expect(failure(zip)).toMatchObject({
      check: "size",
      message: expect.stringMatching(/declared size/),
    });
  });

  test("a lying header cannot inflate a bomb into memory", () => {
    const bomb = deflateRawSync(new Uint8Array(50 * 1024 * 1024));
    const files = new Map([["static/bomb.json", bomb]]);
    const zip = writeZip(files);
    // Rewrite the entry as deflated data that claims to be 100 bytes.
    patchCentral(zip, "static/bomb.json", (v, at) => {
      v.setUint16(at + 10, 8, true);
      v.setUint32(at + 24, 100, true);
    });
    expect(failure(zip).check).toBe("size");
  });

  test("more than 100 files is refused", () => {
    const files = exampleFiles();
    for (let i = 0; i < 100; i++) files.set(`static/f${i}.json`, enc(`{"i":${i}}`));
    expect(failure(depx(files))).toMatchObject({
      check: "size",
      message: expect.stringMatching(/100/),
    });
  });

  test("anything that is not a zip is refused", () => {
    expect(failure(enc("not a zip")).check).toBe("size");
  });
});

describe("2. paths", () => {
  test("a ../ path is refused", () => {
    const files = exampleFiles();
    files.set("dist/../../evil.mjs", enc("x"));
    expect(failure(depx(files))).toMatchObject({
      check: "paths",
      message: expect.stringMatching(/unsafe path/),
    });
  });

  test("an absolute path is refused", () => {
    const files = exampleFiles();
    files.set("/etc/passwd", enc("x"));
    expect(failure(depx(files)).check).toBe("paths");
  });

  test("a symlink is refused", () => {
    const zip = depx();
    patchCentral(zip, "static/icon.svg", (v, at) => {
      v.setUint8(at + 5, 3);
      v.setUint32(at + 38, 0o120777 << 16, true);
    });
    expect(failure(zip)).toMatchObject({
      check: "paths",
      message: expect.stringMatching(/symlink/),
    });
  });

  test("a file outside the layout is refused", () => {
    const files = exampleFiles();
    files.set("notes.txt", enc("x"));
    expect(failure(depx(files)).check).toBe("paths");
  });

  test("a path no disk can hold is refused", () => {
    for (const [name, why] of [
      ["dist/a\0b.js", /unsafe path/],
      ["dist/a\nb.js", /unsafe path/],
      [`dist/${"é".repeat(128)}.js`, /too long a path/],
      [`dist/${"a/".repeat(600)}b.js`, /too long a path/],
    ] as const)
      expect(failure(depx(exampleFiles().set(name, enc("x"))))).toMatchObject({
        check: "paths",
        message: expect.stringMatching(why),
      });
    const both = exampleFiles().set("dist/a", enc("x")).set("dist/a/b.js", enc("x"));
    expect(failure(depx(both))).toMatchObject({
      check: "paths",
      message: '"dist/a" is both a file and a folder',
    });
  });

  test("paths run before checksums", () => {
    const files = exampleFiles();
    files.set("../evil.mjs", enc("x"));
    expect(failure(depx(files, false)).check).toBe("paths");
  });
});

describe("3. checksums", () => {
  test("a missing line is refused", () => {
    const files = exampleFiles();
    const sums = checksumsFile(files)
      .split("\n")
      .filter((l) => !l.endsWith("worker/index.mjs"));
    files.set("checksums.sha256", enc(sums.join("\n")));
    expect(failure(depx(files, false))).toMatchObject({
      check: "checksums",
      message: '"worker/index.mjs" is not listed in checksums.sha256',
    });
  });

  test("a changed file is refused", () => {
    const files = exampleFiles();
    files.set("checksums.sha256", enc(checksumsFile(files)));
    files.set("worker/index.mjs", enc("export function check() { return 2; }\n"));
    expect(failure(depx(files, false)).message).toMatch(/does not match its checksum/);
  });

  test("a listed file that is missing is refused", () => {
    const files = exampleFiles();
    const sums = checksumsFile(files);
    files.delete("dist/style.css");
    files.set("checksums.sha256", enc(sums));
    expect(failure(depx(files, false)).message).toMatch(
      /"dist\/style.css" is listed .* but missing/,
    );
  });

  test("no checksums.sha256 at all is refused", () => {
    expect(failure(depx(exampleFiles(), false))).toMatchObject({
      check: "checksums",
      message: "checksums.sha256 is missing",
    });
  });
});

describe("signPackage", () => {
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

  test("signPackage makes a package checkPackage verifies", () => {
    for (const key of [privateKey, pem]) {
      const zip = signPackage(depx(), key);
      expect(checkPackage(zip, { ...opts, publicKey })).toMatchObject({ ok: true, verified: true });
      expect(zip).toEqual(signed());
    }
  });

  test("signPackage replaces an old signature", () => {
    const other = generateKeyPairSync("ed25519");
    const zip = signPackage(signed(exampleFiles(), other.privateKey), privateKey);
    expect(checkPackage(zip, { ...opts, publicKey })).toMatchObject({ ok: true, verified: true });
    expect(failure(zip, { ...opts, publicKey: other.publicKey }).check).toBe("signature");
  });

  test("signPackage refuses a package that does not pass the checks", () => {
    const files = exampleFiles();
    files.set("notes.txt", enc("x"));
    expect(() => signPackage(depx(files), privateKey)).toThrow(/outside the .depx layout/);
    expect(() => signPackage(enc("not a zip"), privateKey)).toThrow(/not a valid zip/);
  });

  test("signPackage does not launder a symlink or a file written twice", () => {
    const link = depx();
    patchCentral(link, "static/icon.svg", (v, at) => {
      v.setUint8(at + 5, 3);
      v.setUint32(at + 38, 0o120777 << 16, true);
    });
    expect(() => signPackage(link, privateKey)).toThrow(/is a symlink/);
    const files = exampleFiles();
    files.set("dist/a.css", enc("a{}"));
    files.set("dist/b.css", enc("b{}"));
    const twice = depx(files);
    patchCentral(twice, "dist/b.css", (v, at) => v.setUint8(at + 46 + "dist/".length, 0x61));
    expect(() => signPackage(twice, privateKey)).toThrow(/appears twice/);
  });

  test("what is added after signPackage is refused, or changes no file", () => {
    const zip = signPackage(depx(), privateKey);
    const before = checkPackage(zip, { ...opts, publicKey });
    if (!before.ok) throw new Error(before.message);
    const tail = new Uint8Array([...zip, 1, 2, 3]);
    expect(checkPackage(tail, { ...opts, publicKey })).toEqual(before);
    const more = new Map(before.contents).set("dist/evil.mjs", enc("1"));
    expect(failure(writeZip(more), { ...opts, publicKey }).check).toBe("checksums");
    more.set("checksums.sha256", enc(checksumsFile(more)));
    expect(failure(writeZip(more), { ...opts, publicKey }).check).toBe("signature");
  });

  test("a package with as many files as allowed can be signed", () => {
    const files = exampleFiles();
    // checksums.sha256 is one of the 100, signature.sig is not.
    for (let i = files.size + 1; i < LIMITS.files; i++) files.set(`dist/${i}.css`, enc(`${i}`));
    const zip = signPackage(depx(files), privateKey);
    expect(checkPackage(zip, { ...opts, publicKey })).toMatchObject({ ok: true, verified: true });
    files.set("dist/more.css", enc("x"));
    expect(failure(depx(files)).message).toMatch(/101 files, over the limit of 100/);
  });

  test("signPackage takes only an Ed25519 private key, and never repeats it", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey;
    const broken = pem.replace("MC4C", "XXXX");
    for (const key of [rsa, publicKey, broken, "", "c2VjcmV0"])
      expect(() => signPackage(depx(), key)).toThrow(
        new TypeError("privateKey must be an unencrypted Ed25519 private key in PEM"),
      );
  });
});

describe("4. signature", () => {
  test("a valid signature verifies", () => {
    expect(checkPackage(signed(), { ...opts, publicKey })).toMatchObject({
      ok: true,
      verified: true,
    });
  });

  test("an unsigned package is accepted as not verified", () => {
    expect(checkPackage(depx(), { ...opts, publicKey })).toMatchObject({
      ok: true,
      verified: false,
    });
  });

  test("a signature from another key is rejected", () => {
    const other = generateKeyPairSync("ed25519").privateKey;
    expect(failure(signed(exampleFiles(), other), { ...opts, publicKey })).toMatchObject({
      check: "signature",
    });
  });

  test("a garbage signature is rejected", () => {
    const all = exampleFiles();
    all.set("checksums.sha256", enc(checksumsFile(all)));
    all.set("signature.sig", enc("not a signature"));
    expect(failure(writeZip(all), { ...opts, publicKey }).check).toBe("signature");
  });

  test("a PEM key works as well as a KeyObject", () => {
    const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
    expect(checkPackage(signed(), { ...opts, publicKey: pem })).toMatchObject({ verified: true });
  });

  test("a non-Ed25519 key is a caller error", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey;
    expect(() => checkPackage(signed(), { ...opts, publicKey: rsa })).toThrow(/Ed25519/);
  });
});

describe("5. manifest", () => {
  const withManifest = (
    change: (m: ReturnType<typeof exampleManifest> & Record<string, unknown>) => void,
  ) => {
    const m = exampleManifest() as ReturnType<typeof exampleManifest> & Record<string, unknown>;
    change(m);
    return depx(exampleFiles(m));
  };

  test("an unknown field is refused", () => {
    expect(failure(withManifest((m) => (m.extra = true)))).toMatchObject({
      check: "manifest",
      message: expect.stringMatching(/extra/),
    });
  });

  test("a NEVER_GRANTED permission is refused", () => {
    expect(failure(withManifest((m) => m.permissions.push("delete_team"))).message).toMatch(
      /"delete_team" is never granted/,
    );
  });

  test("compat is checked against the Deplo version", () => {
    expect(failure(depx(), { deploVersion: "0.8.5" }).message).toMatch(
      /needs Deplo 0.9.0 or later/,
    );
    expect(failure(depx(), { deploVersion: "0.9.0-canary.7" }).check).toBe("manifest");
    const capped = withManifest((m) => {
      m.compat.deploMax = "0.9.5";
    });
    expect(failure(capped, { deploVersion: "1.0.0" }).message).toMatch(/up to 0.9.5/);
    expect(checkPackage(capped, { deploVersion: "0.9.5" }).ok).toBe(true);
    expect(checkPackage(depx(), { deploVersion: null }).ok).toBe(true);
  });

  test("dist/ needs ui, and a declared entry must be in the package", () => {
    const noUi = exampleManifest() as Record<string, unknown>;
    delete noUi.ui;
    delete noUi.slots;
    noUi.permissions = (noUi.permissions as string[]).filter((p) => !p.startsWith("ui.slot"));
    expect(failure(depx(exampleFiles(noUi))).message).toBe("dist/ needs a ui section");
    const files = exampleFiles();
    files.delete("static/icon.svg");
    expect(failure(depx(files)).message).toBe(
      '"static/icon.svg" is declared but not in the package',
    );
    const own = exampleManifest();
    Object.assign(own.ui.pages[0] as object, { icon: "static/overview.svg" });
    expect(failure(depx(exampleFiles(own))).message).toBe(
      '"static/overview.svg" is declared but not in the package',
    );
  });

  test("invalid JSON is refused", () => {
    const files = exampleFiles();
    files.set("manifest.json", enc("{"));
    expect(failure(depx(files)).check).toBe("manifest");
  });

  test("an invalid deploVersion is a caller error", () => {
    expect(() => checkPackage(depx(), { deploVersion: "latest" })).toThrow(TypeError);
  });
});

describe("locales/", () => {
  const withLocale = (name: string, body: unknown) => {
    const files = exampleFiles();
    files.set(name, enc(typeof body === "string" ? body : JSON.stringify(body)));
    return depx(files);
  };
  const it = {
    name: "Uptime",
    description: "Controlla che le App rispondano.",
    "permissions.ext.uptime.add_check": "Aggiungere un controllo",
    "pages./.title": "Uptime",
    "settings.slackWebhook.label": "Webhook di Slack",
    "ui.free.text": "Qualsiasi testo della pagina",
  };

  test("manifest texts and ui.* keys pass, in each of Deplo's six languages", () => {
    for (const lang of ["en", "it", "es", "de", "fr", "pt-BR"])
      expect(checkPackage(withLocale(`locales/${lang}.json`, it), opts).ok).toBe(true);
  });

  test("a file that is not <lang>.json of a Deplo language is refused", () => {
    for (const name of [
      "locales/pt.json",
      "locales/pt-br.json",
      "locales/en.txt",
      "locales/README",
    ])
      expect(failure(withLocale(name, {}))).toMatchObject({
        check: "paths",
        message: expect.stringContaining(name),
      });
  });

  test("a subfolder is refused", () => {
    expect(failure(withLocale("locales/it/ui.json", {})).check).toBe("paths");
    expect(failure(withLocale("locales/en.json/it.json", {})).check).toBe("paths");
  });

  test("a file over the per-file limit is refused", () => {
    const big = randomBytes(LIMITS.staticFile).toString("base64");
    expect(failure(withLocale("locales/it.json", { "ui.big": big }))).toMatchObject({
      check: "size",
      message: '"locales/it.json" is over 512 KB',
    });
  });

  test("invalid JSON or a non-object is refused", () => {
    expect(failure(withLocale("locales/it.json", "{")).message).toMatch(/locales\/it.json/);
    expect(failure(withLocale("locales/it.json", ["Uptime"])).message).toBe(
      "locales/it.json is not a JSON object",
    );
  });

  test("a value that is not a string is refused, naming file and key", () => {
    expect(
      failure(withLocale("locales/it.json", { ...it, "ui.nested": { a: "b" } })),
    ).toMatchObject({ check: "manifest", message: 'locales/it.json: "ui.nested" is not a string' });
    expect(failure(withLocale("locales/de.json", { name: 1 })).message).toBe(
      'locales/de.json: "name" is not a string',
    );
  });

  test("a manifest key naming nothing in the manifest is refused", () => {
    for (const key of [
      "settings.missing.label",
      "pages./missing.title",
      "permissions.ext.uptime.missing",
      "permissions.apps.read",
    ])
      expect(failure(withLocale("locales/it.json", { ...it, [key]: "x" })).message).toBe(
        `locales/it.json: "${key}" is not a text of the manifest or a ui.* key`,
      );
  });

  test("any other key is refused", () => {
    for (const key of ["version", "author.name", "title", "ui"])
      expect(failure(withLocale("locales/fr.json", { [key]: "x" }))).toMatchObject({
        check: "manifest",
        message: expect.stringContaining(`"${key}"`),
      });
  });
});

describe("6. static", () => {
  const bytes = (...parts: (string | number[])[]) =>
    new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...enc(p)] : p)));
  const withStatic = (entries: Record<string, Uint8Array | string>) => {
    const files = exampleFiles();
    for (const [name, body] of Object.entries(entries))
      files.set(name, typeof body === "string" ? enc(body) : body);
    return depx(files);
  };

  test("the seven types pass when their bytes match their name", () => {
    const r = checkPackage(
      withStatic({
        "static/a.png": bytes([0x89], "PNG\r\n", [0x1a, 0x0a, 0, 0]),
        "static/b.jpg": bytes([0xff, 0xd8, 0xff, 0xe0]),
        "static/c.JPEG": bytes([0xff, 0xd8, 0xff, 0xdb]),
        "static/d.webp": bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "),
        "static/e.woff2": bytes("wOF2", [0, 1]),
        "static/f.json": '{"a":1}',
        "static/icons/g.svg": "<svg viewBox='0 0 1 1'></svg>",
      }),
      opts,
    );
    expect(r.ok).toBe(true);
  });

  test("an SVG may link inside itself, carry an image inline and have a prolog", () => {
    const svg = `\uFEFF<?xml version="1.0"?>
<!-- logo -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <defs><linearGradient id="g"/></defs>
  <title>a > b, not an onload="x"</title>
  <rect fill="url(#g)" data-note='onclick=" here is text' style="filter: url( '#g' )"/>
  <path style="fill:url(&quot;#g&quot;)"/>
  <use href="#g"/><use xlink:href=" #g"/>
  <image href="data:image/png;base64,iVBORw0KGgo="/>
  <style><![CDATA[ rect { fill: url(#g) } ]]></style>
</svg>`;
    expect(checkPackage(withStatic({ "static/icon.svg": svg }), opts).ok).toBe(true);
  });

  test("an extension named like an object's own method is refused, not a crash", () => {
    for (const name of ["static/a.constructor", "static/a.toString"])
      expect(failure(withStatic({ [name]: "x" })).check).toBe("static");
  });

  test("an SVG link to another file, even in the package, is refused", () => {
    for (const svg of [
      "<svg><use href='icons.svg#a'/></svg>",
      "<svg><a href='javascript:alert(1)'/></svg>",
      "<svg><a HREF=//example.org/></svg>",
      "<svg style='background: URL(\"https://example.org/x.png\")'/>",
      "<svg style='background: &#117;&#x72;l(https://example.org/x.png)'/>",
      "<svg style='background: url(&quot;https://example.org/x.png&quot;)'/>",
      "<svg style='background: &#0000000117;rl(https://example.org/x.png)'/>",
      "<svg style='background: u\\72l(https://example.org/x.png)'/>",
      "<svg><style>@\\69 mport 'https://example.org/x.css'</style></svg>",
    ])
      expect(failure(withStatic({ "static/icon.svg": svg })).message).toMatch(
        /is an SVG with an external link/,
      );
  });

  test("a > inside an attribute value does not end the tag", () => {
    expect(
      failure(withStatic({ "static/icon.svg": "<svg><g title='a > b' onclick='x'/></svg>" }))
        .message,
    ).toBe('"static/icon.svg" is an SVG with an event handler (onclick)');
  });

  test("a tag left open does not hide the next one", () => {
    expect(
      failure(withStatic({ "static/icon.svg": "<svg a <script>x</script></svg>" })).message,
    ).toBe('"static/icon.svg" is an SVG with a <script>');
  });

  test("hostile input is scanned in linear time", () => {
    const start = performance.now();
    for (const svg of [
      `<svg>${"<!--".repeat(50_000)}`,
      `<svg ${"a ".repeat(100_000)}/>`,
      `<svg>${"url(".repeat(50_000)}`,
      `${"<!--x-->".repeat(50_000)}<svg/>`,
      `<svg>${"<g a='>".repeat(50_000)}`,
    ]) {
      // Random bytes keep the compression ratio under 10:1, so the scan is reached.
      const noise = bytes([0x89], "PNG\r\n", [0x1a, 0x0a], [...randomBytes(400 * 1024)]);
      const r = checkPackage(withStatic({ "static/icon.svg": svg, "static/n.png": noise }), opts);
      expect(r.ok || r.check === "static").toBe(true);
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

test("an external link in an SVG is found behind letters that grow in lower case", () => {
  const svg = `<svg><title>${"İ".repeat(300)}</title><style>a{fill:url(https://x.example/y)}</style>${" ".repeat(300)}#</svg>`;
  expect(failure(depx(exampleFiles().set("static/icon.svg", enc(svg))))).toMatchObject({
    check: "static",
    message: expect.stringMatching(/an external link/),
  });
});

describe("7. code", () => {
  const withCode = (dist: string, worker = "export function check() { return 1; }\n") => {
    const files = exampleFiles();
    files.set("dist/index.mjs", enc(dist));
    files.set("worker/index.mjs", enc(worker));
    return depx(files);
  };
  const refusal = (dist: string) => failure(withCode(dist)).message;

  test("the words only in strings, comments, regexps or longer names pass", () => {
    expect(checkPackage(withCode(`let a = n++/2; const s = "a/b eval c";`), opts).ok).toBe(true);
    const src = `#!/usr/bin/env node eval
// eval("x"); new Function("y")
/* import "https://example.org/x.mjs" */
const evaluate = 'eval(1)', retrieval = "new Function()", t = \`\${evaluate} eval \\\` eval\`;
const re = /eval|new Function|["'\`]/g, half = evaluate.length / 2 / 1;
const f = Function.prototype, g = new FunctionWrapper(), h = new $Function();
export { evaluate as default } from "./chunk.mjs";
import("./local.mjs"); fetch("https://example.org/data.json");
const u = new URL("//example.org", import.meta.url);`;
    expect(checkPackage(withCode(src, src), opts).ok).toBe(true);
  });

  test("eval and new Function are refused wherever they are in the code", () => {
    for (const src of [
      "eval('1')",
      "(0, eval)('1')",
      "const run = eval; run('1')",
      "f(eval)",
      "x = [...eval]",
      "x = { eval }",
      "x = { a, eval }",
      "x = { [eval]: 1 }",
      "x = { ...eval }",
      "x = c ? eval : 1",
      "x = { a: c ? eval : 1 }",
      "function f() { eval('1') }",
      "if (a) { eval('1') }",
      "{ eval('1') }",
      "a => { eval('1') }",
      "x = { m() { eval('1') } }",
      "class A { m() { eval('1') } }",
      "x++\n{ eval('1') }",
      "function* g() { yield\n{ eval('1') } }",
      "label: { eval('1') }",
      "class A { x = eval }",
      "class A extends B {}; { eval('1') }",
      `x = \`\${ { a: eval('1') }.a }\``,
      "x = a / 2; eval('1')",
      "x++/1;eval('1')/2",
      "x--/1;eval('1')/2",
      "x = /'/.test(y); eval('1')",
      `x = \`\${\`\${eval}\`}\``,
      "\\u0065val('1')",
      "\\u{65}val('1')",
    ])
      expect(refusal(src)).toBe('"dist/index.mjs" uses eval');
    for (const src of ["new Function('return 1')", "new /* x */ Function", "new\nFunction()"])
      expect(refusal(src)).toBe('"dist/index.mjs" uses new Function');
  });

  test("eval as a member name is not the global one and passes", () => {
    for (const src of [
      "globalThis.eval('1')",
      "a?.eval('1')",
      "a . /* x */ eval",
      "x = { eval: 1 }",
      "x = { a: 1, eval: () => 1 }",
      "x = { eval() { return 1; } }",
      "x = { async eval() {}, *eval() {}, get eval() { return 1; } }",
      "f({ eval /* key */ : 1 })",
      "function f() { return { eval() {} }; }",
      "class A { eval() {} static eval() {} eval = 1; m() {} eval() {} }",
      "x = class extends f({}) { eval() {} }",
    ])
      expect(checkPackage(withCode(src), opts).ok, src).toBe(true);
  });

  test("a static or dynamic import of a remote module is refused", () => {
    for (const [src, url] of [
      ['import x from "https://example.org/x.mjs"', "https://example.org/x.mjs"],
      ["import'http://example.org/x.mjs'", "http://example.org/x.mjs"],
      ['export * from "//example.org/x.mjs"', "//example.org/x.mjs"],
      ['export { a } from"HTTPS://example.org/x.mjs"', "HTTPS://example.org/x.mjs"],
      [`await import(\`https://\${host}/x.mjs\`)`, "https://"],
      ['await import( /* x */ " https://example.org/x.mjs")', "https://example.org/x.mjs"],
    ] as const)
      expect(refusal(src)).toBe(`"dist/index.mjs" uses a remote import ("${url}")`);
  });

  test("the worker is checked too, and files that are not JavaScript are not", () => {
    expect(failure(withCode("", "eval('1')")).message).toBe('"worker/index.mjs" uses eval');
    const files = exampleFiles();
    files.set("dist/style.css", enc(".eval { color: red }"));
    files.set("dist/index.mjs.map", enc('{"names":["eval"]}'));
    expect(checkPackage(depx(files), opts).ok).toBe(true);
  });

  test("hostile input is scanned in linear time", () => {
    const start = performance.now();
    for (const src of [
      "`${".repeat(200_000),
      "/*".repeat(200_000),
      "/[".repeat(200_000),
      "'\\".repeat(200_000),
      "\\u{".repeat(200_000),
      "import(".repeat(200_000),
    ]) {
      const files = exampleFiles();
      files.set("dist/index.mjs", enc(src));
      // Random bytes keep the compression ratio under 10:1, so the scan is reached.
      files.set(
        "static/n.png",
        new Uint8Array([0x89, ...enc("PNG\r\n"), 0x1a, 0x0a, ...randomBytes(1024 * 500)]),
      );
      const r = checkPackage(depx(files), opts);
      expect(r.ok || r.check === "code").toBe(true);
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
