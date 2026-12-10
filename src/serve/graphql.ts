import type { Fetch } from "../host/egress.js";
import { DeploError, ERROR_CODES, type ErrorCode } from "../v1/errors.js";

export type Gql = <T = Record<string, unknown>>(
  query: string,
  variables?: Record<string, unknown>,
  teamId?: string,
) => Promise<T>;

// The real panel's API, with an instance admin's token; x-deplo-team picks the team a field acts in.
export function deploGraphql(url: string, token: string, f: Fetch = fetch): Gql {
  return async (query, variables = {}, teamId) => {
    const res = await f(`${url.replace(/\/$/, "")}/api/graphql`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(teamId ? { "x-deplo-team": teamId } : {}),
      },
      body: JSON.stringify({ query, variables }),
    }).catch((e: Error) => {
      throw new DeploError("UNAVAILABLE", `Deplo did not answer: ${e.message}`);
    });
    const j = (await res.json().catch(() => ({}))) as {
      data?: unknown;
      errors?: { message: string; extensions?: { code?: string } }[];
    };
    const e = j.errors?.[0];
    if (e) {
      const code = (ERROR_CODES as readonly string[]).includes(e.extensions?.code ?? "")
        ? (e.extensions?.code as ErrorCode)
        : "BAD_INPUT";
      // The document or its variables do not fit this Deplo's schema: another shape may.
      const schema =
        e.extensions?.code === "GRAPHQL_VALIDATION_FAILED" ||
        /^Variable "\$\w+" (has invalid value|got invalid value)/.test(e.message);
      throw Object.assign(new DeploError(code, e.message), { schema });
    }
    if (!res.ok || !j.data) throw new DeploError("UNAVAILABLE", `Deplo answered ${res.status}`);
    return j.data as never;
  };
}

export type Mcp = <T>(tool: string, args: Record<string, unknown>, teamId?: string) => Promise<T>;

// Deplo's MCP server, same token and gates: it reads what an older Deplo's GraphQL lacks (logs).
export function deploMcp(url: string, token: string, f: Fetch = fetch): Mcp {
  return async <T>(tool: string, args: Record<string, unknown>, teamId?: string) => {
    const res = await f(`${url.replace(/\/$/, "")}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        ...(teamId ? { "x-deplo-team": teamId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
    }).catch((e: Error) => {
      throw new DeploError("UNAVAILABLE", `Deplo did not answer: ${e.message}`);
    });
    const text = await res.text();
    const body = text.trimStart().startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "");
    const j = JSON.parse(body || "{}") as {
      result?: { isError?: boolean; content?: { text?: string }[] };
      error?: { message: string };
    };
    const out = j.result?.content?.[0]?.text ?? "";
    if (j.error || j.result?.isError || !out)
      throw new DeploError(
        "UNAVAILABLE",
        j.error?.message || out || `Deplo answered ${res.status}`,
      );
    return JSON.parse(out) as T;
  };
}

// A GraphQL string literal: ids go inline, so one document fits an ID! and a String! argument alike.
export const lit = (v: string) => JSON.stringify(v);

// The same call in each Deplo API shape, newest first; the one this Deplo accepts is remembered.
export function shapes(gql: Gql) {
  const picked = new Map<string, number>();
  return async <T>(
    key: string,
    variants: [string, Record<string, unknown>?][],
    teamId?: string,
  ): Promise<T> => {
    const from = picked.get(key) ?? 0;
    for (let k = from; k < variants.length; k++) {
      const [doc, vars] = variants[k] as [string, Record<string, unknown>?];
      try {
        const r = await gql<T>(doc, vars ?? {}, teamId);
        picked.set(key, k);
        return r;
      } catch (e) {
        if (!(e as { schema?: boolean }).schema || k === variants.length - 1) throw e;
      }
    }
    throw new DeploError("UNAVAILABLE", `this Deplo has no ${key}`);
  };
}
