import type { Sql } from "../../host/postgres.js";
import type { ServiceTarget } from "../../v1/types.js";
import { type Gql, type Mcp, shapes } from "../graphql.js";
import {
  APP_FIELDS,
  type AppRec,
  type DeploApp,
  keyOf,
  no,
  records,
  type Server,
  type ServiceRec,
  type TeamRec,
  type UserRec,
} from "./records.js";

export interface EngineOptions {
  gql: Gql;
  // The same API without a token, for the public registration step.
  publicGql: Gql;
  // Deplo's MCP server, for what this Deplo's GraphQL cannot read.
  mcp?: Mcp;
  sql: Sql;
  deploUrl: string;
  // Where this host answers: activation links point at its /activate page.
  publicUrl: string;
  brand: string;
  // Addresses a host has beyond its own, by server name: they start outside the pool.
  extraAddresses?: Record<string, string[]>;
  // reach and role defaults of an extension's own permission, from the registry.
  ownPermission(name: string): Promise<{ reach: string; defaults: Record<string, boolean> } | null>;
}

// Deplo's reads and the engine's own records, shared by every part of the engine.
export function engineState(o: EngineOptions) {
  const { gql } = o;
  const either = shapes(gql);
  const rec = records(o.sql);
  let usersCache: {
    at: number;
    list: { userId: string; name: string; isInstanceAdmin: boolean; suspended: boolean }[];
  } | null = null;

  async function users() {
    if (usersCache && Date.now() - usersCache.at < 30_000) return usersCache.list;
    const d = await gql<{
      allUsers: { userId: string; name: string; isInstanceAdmin: boolean; suspended: boolean }[];
    }>("{ allUsers { userId name isInstanceAdmin suspended } }");
    usersCache = { at: Date.now(), list: d.allUsers };
    return d.allUsers;
  }

  const servers = async () =>
    (
      await gql<{ servers: Server[] }>(
        "{ servers { id name ip host status cpuCores memoryMb diskGb } }",
      )
    ).servers;
  const appsOf = async (teamId: string) =>
    (await gql<{ apps: DeploApp[] }>(`{ apps { ${APP_FIELDS} } }`, {}, teamId)).apps;
  const appBySlug = async (teamId: string, slug: string) =>
    (
      await gql<{ app: DeploApp | null }>(
        `query($s: String!) { app(slug: $s) { ${APP_FIELDS} } }`,
        { s: slug },
        teamId,
      )
    ).app;

  type Member = { userId: string; rank: string; capabilities: string[] | null };
  const members = async (teamId: string) =>
    (
      await either<{ members: Member[] }>(
        "members",
        [
          ["{ members(limit: 500) { userId rank capabilities } }"],
          ["{ members { userId rank: role capabilities } }"],
        ],
        teamId,
      )
    ).members;

  async function holdingTeam(): Promise<string> {
    const had = await rec.get<string>("config", "holding_team");
    if (had) return had;
    const t = await gql<{ createTeam: { id: string } }>(
      "mutation($n: String!) { createTeam(name: $n) { id } }",
      {
        n: `${o.brand} accounts`,
      },
    );
    await rec.put("config", "holding_team", t.createTeam.id);
    return t.createTeam.id;
  }

  async function team(teamId: string): Promise<TeamRec> {
    return (
      (await rec.get<TeamRec>("team", teamId)) ??
      no("NOT_FOUND", "the extension did not make this team")
    );
  }
  async function user(userId: string): Promise<UserRec> {
    return (
      (await rec.get<UserRec>("user", userId)) ??
      no("NOT_FOUND", "the extension did not make this user")
    );
  }
  async function appRec(appId: string): Promise<AppRec> {
    return (
      (await rec.get<AppRec>("app", appId)) ??
      no("NOT_FOUND", "the extension did not make this App")
    );
  }
  // The Apps a service is: one, or every App of the team.
  async function appsOfTarget(t: ServiceTarget): Promise<AppRec[]> {
    if ("appId" in t) return [await appRec(t.appId)];
    await team(t.teamId);
    return (await rec.list<AppRec>("app")).filter((a) => a.teamId === t.teamId);
  }
  async function service(t: ServiceTarget): Promise<ServiceRec> {
    return (
      (await rec.get<ServiceRec>("service", keyOf(t))) ?? {
        key: keyOf(t),
        state: "active",
        deleteAfter: null,
      }
    );
  }
  const setService = (s: ServiceRec) => rec.put("service", s.key, s);

  return {
    o,
    gql,
    either,
    rec,
    users,
    forgetUsers: () => {
      usersCache = null;
    },
    servers,
    appsOf,
    appBySlug,
    members,
    holdingTeam,
    team,
    user,
    appRec,
    appsOfTarget,
    service,
    setService,
  };
}

export type EngineState = ReturnType<typeof engineState>;
