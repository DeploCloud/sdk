import { expect, test } from "bun:test";
import { zipSync } from "fflate";
import { checkPackage, checksumsFile } from "../src/package/check.js";
import { writeDepx } from "../src/package/zip.js";
import { uptime } from "./fixtures.js";

const enc = (s: string) => new TextEncoder().encode(s);

function pkg(over: Record<string, string> = {}): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>(
    Object.entries({
      "manifest.json": JSON.stringify(uptime()),
      "dist/index.mjs": "export {}",
      "dist/style.css": "body{}",
      "static/icon.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      "worker/index.mjs": "export default {}",
      ...over,
    }).map(([k, v]) => [k, enc(v)]),
  );
  files.set("checksums.sha256", enc(checksumsFile(files)));
  return files;
}

const stepOf = (zip: Uint8Array) => {
  try {
    checkPackage(zip);
    return "ok";
  } catch (e) {
    return (e as { step?: string }).step;
  }
};

test("a well formed package passes", () => {
  const r = checkPackage(writeDepx(pkg()));
  expect(r.manifest.slug).toBe("uptime");
  expect(r.signed).toBe(false);
});

test("openapi.json rides with routes and only as OpenAPI 3.1", () => {
  const routes = [{ method: "GET", path: "/v1/ping" }];
  const m = uptime();
  const withRoutes = JSON.stringify({
    ...m,
    routes,
    permissions: [...m.permissions, "http.inbound"],
  });
  const doc = '{"openapi": "3.1.0"}';
  expect(stepOf(writeDepx(pkg({ "manifest.json": withRoutes, "openapi.json": doc })))).toBe("ok");
  expect(stepOf(writeDepx(pkg({ "openapi.json": doc })))).toBe("manifest");
  const old = '{"swagger": "2.0"}';
  expect(stepOf(writeDepx(pkg({ "manifest.json": withRoutes, "openapi.json": old })))).toBe(
    "manifest",
  );
});

test("a file changed after hashing fails the checksums", () => {
  const files = pkg();
  files.set("worker/index.mjs", enc("export default 1"));
  expect(stepOf(writeDepx(files))).toBe("checksums");
});

test("a file outside the allowed layout fails the paths", () => {
  expect(stepOf(zipSync({ "../evil.js": enc("x") }))).toBe("paths");
  expect(stepOf(zipSync({ "src/worker.ts": enc("x") }))).toBe("paths");
  expect(stepOf(zipSync({ "migrations/001.sql": enc("x") }))).toBe("paths");
});

test("a zip bomb is refused before inflating", () => {
  expect(
    stepOf(zipSync({ "worker/index.mjs": new Uint8Array(4 * 1024 * 1024) }, { level: 9 })),
  ).toBe("size");
});

test("eval in the worker fails the static analysis", () => {
  expect(stepOf(writeDepx(pkg({ "worker/index.mjs": "export default eval('1')" })))).toBe(
    "analysis",
  );
});

test("an svg with a script fails the static check", () => {
  expect(stepOf(writeDepx(pkg({ "static/icon.svg": "<svg><script>x()</script></svg>" })))).toBe(
    "static",
  );
});

test("a declared entry that is missing fails the manifest", () => {
  const files = pkg();
  files.delete("dist/style.css");
  files.set("checksums.sha256", enc(checksumsFile(files)));
  expect(stepOf(writeDepx(files))).toBe("manifest");
});

test("db/ is part of the package layout", () => {
  expect(stepOf(writeDepx(pkg({ "db/schema.json": '{"tables":{}}' })))).toBe("ok");
});
