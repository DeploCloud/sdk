import * as z from "zod";
import { ERROR_CODES } from "../v1/errors.js";
const REASON = {
    200: "OK",
    201: "Created",
    202: "Accepted",
    204: "No content",
};
// Route schemas are zod; anything else is documented as an open object.
function jsonSchema(s) {
    try {
        const { $schema: _, ...out } = z.toJSONSchema(s, {
            io: "input",
            unrepresentable: "any",
        });
        return out;
    }
    catch {
        return {};
    }
}
const json = (schema) => ({ "application/json": { schema } });
function operation(r, spec) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
        name: m[1],
        in: "path",
        required: true,
        schema: { type: "string" },
    }));
    const query = spec?.query ? jsonSchema(spec.query) : null;
    const required = new Set(query?.required ?? []);
    for (const [name, schema] of Object.entries(query?.properties ?? {}))
        params.push({ name, in: "query", required: required.has(name), schema: schema });
    const responses = {};
    for (const [status, schema] of Object.entries(spec?.responses ?? { 200: null }))
        responses[status] = {
            description: REASON[Number(status)] ?? "Success",
            ...(schema && { content: json(jsonSchema(schema)) }),
        };
    responses[429] = {
        description: "Too many requests: wait the seconds in Retry-After",
        headers: { "Retry-After": { schema: { type: "integer" } } },
        content: json({ $ref: "#/components/schemas/Error" }),
    };
    responses.default = {
        description: "An error, with a code that is contract and a message that is not",
        content: json({ $ref: "#/components/schemas/Error" }),
    };
    return {
        operationId: `${r.method.toLowerCase()}${r.path.replace(/\W+(\w)?/g, (_, c = "") => c.toUpperCase())}`,
        summary: spec?.summary ?? `${r.method} ${r.path}`,
        ...(spec?.description && { description: spec.description }),
        ...(params.length && { parameters: params }),
        ...(spec?.body && {
            requestBody: {
                required: !spec.body.safeParse(null).success,
                content: json(jsonSchema(spec.body)),
            },
        }),
        ...(r.auth && { security: [{ key: [] }] }),
        responses,
    };
}
// The document Deplo serves at /api/ext/<slug>/openapi.json, from the manifest and route specs.
export function openApi(m, routes = {}) {
    if (!m.routes?.length)
        return null;
    const paths = {};
    for (const r of m.routes) {
        const ops = paths[r.path] ?? {};
        ops[r.method.toLowerCase()] = operation(r, routes[`${r.method} ${r.path}`]?.spec);
        paths[r.path] = ops;
    }
    return {
        openapi: "3.1.0",
        info: { title: `${m.name} API`, version: m.version, description: m.description },
        servers: [{ url: `/api/ext/${m.slug}` }],
        paths,
        components: {
            securitySchemes: { key: { type: "http", scheme: "bearer" } },
            schemas: {
                Error: {
                    type: "object",
                    required: ["error"],
                    properties: {
                        error: {
                            type: "object",
                            required: ["code", "message"],
                            properties: {
                                code: { type: "string", enum: ["UNAUTHENTICATED", ...ERROR_CODES] },
                                message: { type: "string" },
                            },
                        },
                    },
                },
            },
        },
    };
}
