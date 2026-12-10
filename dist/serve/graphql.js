import { DeploError, ERROR_CODES } from "../v1/errors.js";
// The real panel's API, with an instance admin's token; x-deplo-team picks the team a field acts in.
export function deploGraphql(url, token, f = fetch) {
    return async (query, variables = {}, teamId) => {
        const res = await f(`${url.replace(/\/$/, "")}/api/graphql`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...(teamId ? { "x-deplo-team": teamId } : {}),
            },
            body: JSON.stringify({ query, variables }),
        }).catch((e) => {
            throw new DeploError("UNAVAILABLE", `Deplo did not answer: ${e.message}`);
        });
        const j = (await res.json().catch(() => ({})));
        const e = j.errors?.[0];
        if (e) {
            const code = ERROR_CODES.includes(e.extensions?.code ?? "")
                ? e.extensions?.code
                : "BAD_INPUT";
            // The document or its variables do not fit this Deplo's schema: another shape may.
            const schema = e.extensions?.code === "GRAPHQL_VALIDATION_FAILED" ||
                /^Variable "\$\w+" (has invalid value|got invalid value)/.test(e.message);
            throw Object.assign(new DeploError(code, e.message), { schema });
        }
        if (!res.ok || !j.data)
            throw new DeploError("UNAVAILABLE", `Deplo answered ${res.status}`);
        return j.data;
    };
}
// A GraphQL string literal: ids go inline, so one document fits an ID! and a String! argument alike.
export const lit = (v) => JSON.stringify(v);
// The same call in each Deplo API shape, newest first; the one this Deplo accepts is remembered.
export function shapes(gql) {
    const picked = new Map();
    return async (key, variants, teamId) => {
        const from = picked.get(key) ?? 0;
        for (let k = from; k < variants.length; k++) {
            const [doc, vars] = variants[k];
            try {
                const r = await gql(doc, vars ?? {}, teamId);
                picked.set(key, k);
                return r;
            }
            catch (e) {
                if (!e.schema || k === variants.length - 1)
                    throw e;
            }
        }
        throw new DeploError("UNAVAILABLE", `this Deplo has no ${key}`);
    };
}
