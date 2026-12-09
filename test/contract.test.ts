import { expect, test } from "bun:test";
import { diffDbSchema, parseDbSchema } from "../src/manifest/db.js";
import { localeProblems } from "../src/manifest/locales.js";
import { manifestSchema, parseManifest } from "../src/manifest/schema.js";
import { FRAME_SANDBOX, frameCsp } from "../src/ui/index.js";
import { format } from "../src/v1/i18n.js";
import { uptime } from "./fixtures.js";

const errors = (m: unknown) => {
  const r = manifestSchema.safeParse(m);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

const staff = () => ({
  ...uptime(),
  slug: "hosting",
  profile: "hosting",
  permissions: ["teams.provision", "http.inbound", "storage.write"],
  user_permissions: [
    {
      name: "ext.hosting.manage_products",
      label: "Manage products",
      reach: "instance",
      defaults: { owner: false, member: false, viewer: false },
    },
  ],
  actions: { "products.save": "ext.hosting.manage_products", "services.list": "view_users" },
  routes: [{ method: "PUT", path: "/v1/services/{serviceId}", auth: { bearer: "keys.hash" } }],
  schedules: undefined,
  ui: {
    entry: "dist/index.mjs",
    area: "instance",
    home: "/",
    pages: [
      { path: "/", title: "Overview", permission: "view_users", icon: "layout-dashboard" },
      { path: "/products", title: "Products", permission: "ext.hosting.manage_products" },
    ],
  },
});

test("a staff extension with a profile, routes and instance pages is valid", () => {
  expect(errors(staff())).toEqual([]);
});

test("instance actions need a profile", () => {
  expect(errors({ ...staff(), profile: undefined })).toContain(
    "instance actions need a profile: only a preinstalled extension holds them",
  );
});

test("routes need http.inbound, unique keys and unique parameters", () => {
  const m = staff();
  expect(errors({ ...m, permissions: ["teams.provision"] })).toContain(
    'routes need the "http.inbound" permission',
  );
  expect(errors({ ...m, routes: [...m.routes, ...m.routes] })).toContain(
    "a route is declared twice",
  );
  expect(errors({ ...m, routes: [{ method: "GET", path: "/a/{x}/{x}" }] })).toContain(
    "a path parameter is named twice",
  );
  expect(errors({ ...m, routes: [{ method: "GET", path: "/a/../b" }] }).length).toBe(0);
  expect(errors({ ...m, routes: [{ method: "GET", path: "a" }] }).length).toBe(1);
});

test("an instance page needs an instance permission and home must be a page", () => {
  const m = staff();
  const team = { ...m.ui, pages: [{ path: "/", title: "x", permission: "deploy_apps" }] };
  expect(errors({ ...m, ui: team })).toContain("an instance page needs an instance permission");
  expect(errors({ ...m, ui: { ...m.ui, home: "/nope" } })).toContain("home must be a page");
  expect(errors({ ...m, ui: { ...m.ui, area: "team" } })).toContain(
    "only the instance area has a home",
  );
});

test("approved destinations count toward the five", () => {
  const p = ["a", "b", "c", "d", "e"].map((h) => `net.fetch: ${h}.example.com`);
  expect(errors({ ...uptime(), permissions: [...p, "net.fetch.approved: billing"] })).toContain(
    "at most 5 outbound destinations",
  );
});

const tables = {
  tables: {
    keys: {
      columns: {
        id: { type: "text", primaryKey: true },
        hash: { type: "text" },
        secret: { type: "secret", nullable: true },
      },
      indexes: [{ columns: ["hash"], unique: true }],
    },
  },
};

test("db/schema.json: one primary key, no indexed secret, defaults that fit", () => {
  expect(parseDbSchema(tables).tables.keys?.columns.id?.primaryKey).toBe(true);
  const bad = structuredClone(tables) as typeof tables & Record<string, never>;
  (bad.tables.keys.indexes as unknown[]).push({ columns: ["secret"] });
  expect(() => parseDbSchema(bad)).toThrow("cannot be indexed");
  expect(() =>
    parseDbSchema({ tables: { t: { columns: { id: { type: "integer", default: "x" } } } } }),
  ).toThrow();
});

test("an update of db/ only adds", () => {
  const from = parseDbSchema(tables);
  const grown = structuredClone(tables);
  Object.assign(grown.tables.keys.columns, { note: { type: "text", nullable: true } });
  expect(diffDbSchema(from, parseDbSchema(grown))).toEqual([]);
  const shrunk = structuredClone(tables);
  delete (shrunk.tables.keys.columns as Record<string, unknown>).secret;
  Object.assign(shrunk.tables.keys.columns, { must: { type: "text" } });
  expect(diffDbSchema(from, parseDbSchema(shrunk))).toEqual([
    'column "keys.secret" removed',
    'new column "keys.must" needs nullable or a default',
  ]);
  expect(diffDbSchema(from, parseDbSchema({ tables: {} }))).toEqual(['table "keys" removed']);
});

test("locales: manifest keys only in translations, messages follow en.json", () => {
  const m = parseManifest(staff());
  const files = new Map<string, unknown>([
    ["locales/en.json", { messages: { hello: "Hi {name}" } }],
    [
      "locales/it.json",
      { name: "Hosting", "pages./products.title": "Prodotti", messages: { hello: "Ciao {name}" } },
    ],
  ]);
  expect(localeProblems(m, files)).toEqual([]);
  files.set("locales/de.json", { slug: "x", messages: { bye: "Tschüss", hello: "Hallo {who}" } });
  files.set("locales/xx.json", {});
  files.set("locales/en.json", { name: "Hosting", messages: { hello: "Hi {name}" } });
  expect(localeProblems(m, files)).toEqual([
    'locales/en.json: "name" is the manifest\'s own English',
    'locales/de.json: "slug" is not in the manifest',
    "locales/de.json: messages.bye is not in locales/en.json",
    "locales/de.json: messages.hello uses {who}, which English does not",
    "locales/xx.json: not one of en, it, es, de, fr, pt-BR",
  ]);
});

test("format: placeholders and plurals", () => {
  const msg = "{count, plural, =0 {No services} one {# service for {who}} other {# services}}";
  expect(format(msg, { count: 0 })).toBe("No services");
  expect(format(msg, { count: 1, who: "Ada" })).toBe("1 service for Ada");
  expect(format(msg, { count: 3 })).toBe("3 services");
  expect(format("Hi {name}, {missing}", { name: "Ada" })).toBe("Hi Ada, {missing}");
});

test("a page's forms fire submit but can send nothing anywhere", () => {
  expect(FRAME_SANDBOX.split(" ").sort()).toEqual(["allow-forms", "allow-scripts"]);
  expect(frameCsp("https://ext.deplo.test")).toContain("form-action 'none'");
  expect(frameCsp("https://ext.deplo.test")).toContain(`sandbox ${FRAME_SANDBOX}`);
  expect(FRAME_SANDBOX).not.toContain("allow-same-origin");
});
