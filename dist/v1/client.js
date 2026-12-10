import { DeploError } from "./errors.js";
// The worker's client: every call goes through one transport, the host's __deplo.call.
export function createClient(transport) {
    const call = async (action, input = {}) => {
        try {
            return await transport(action, input);
        }
        catch (e) {
            throw DeploError.from(e);
        }
    };
    const host = (k, input) => call(k, input);
    const fn = (a) => (input) => call(a, input);
    const table = (name) => ({
        select: (q = {}) => host("db.select", { table: name, ...q }),
        first: async (where) => (await host("db.select", { table: name, where: where, limit: 1 }))[0] ??
            null,
        count: async (where) => (await host("db.count", { table: name, where: where })).count,
        insert: async (rows) => (await host("db.insert", {
            table: name,
            rows: (Array.isArray(rows) ? rows : [rows]),
        })).count,
        update: async (where, set) => (await host("db.update", { table: name, where: where, set: set })).count,
        delete: async (where) => (await host("db.delete", { table: name, where: where })).count,
    });
    return {
        call: (action, input) => call(action, input),
        apps: { list: fn("apps.list"), read: fn("apps.read"), restart: fn("apps.restart") },
        logs: { read: fn("logs.read") },
        db: { table, batch: async (ops) => (await host("db.batch", { ops })).counts },
        settings: () => host("settings.read", {}),
        fetch: (req) => host("net.fetch", req),
        crypto: {
            random: async (bytes = 24) => (await host("crypto.random", { bytes })).base64url,
            sha256: async (data) => (await host("crypto.sha256", { data })).hex,
            hmacSha256: async (key, data) => (await host("crypto.hmac", { key, data })).hex,
        },
        messages: (locale) => host("locale.messages", { locale }),
        instance: () => host("instance.info", {}),
    };
}
