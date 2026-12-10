import { shapes } from "../graphql.js";
import { APP_FIELDS, keyOf, no, records, } from "./records.js";
// Deplo's reads and the engine's own records, shared by every part of the engine.
export function engineState(o) {
    const { gql } = o;
    const either = shapes(gql);
    const rec = records(o.sql);
    let usersCache = null;
    async function users() {
        if (usersCache && Date.now() - usersCache.at < 30_000)
            return usersCache.list;
        const d = await gql("{ allUsers { userId name isInstanceAdmin suspended } }");
        usersCache = { at: Date.now(), list: d.allUsers };
        return d.allUsers;
    }
    const servers = async () => (await gql("{ servers { id name ip host status cpuCores memoryMb diskGb } }")).servers;
    const appsOf = async (teamId) => (await gql(`{ apps { ${APP_FIELDS} } }`, {}, teamId)).apps;
    const appBySlug = async (teamId, slug) => (await gql(`query($s: String!) { app(slug: $s) { ${APP_FIELDS} } }`, { s: slug }, teamId)).app;
    const members = async (teamId) => (await either("members", [
        ["{ members(limit: 500) { userId rank capabilities } }"],
        ["{ members { userId rank: role capabilities } }"],
    ], teamId)).members;
    async function holdingTeam() {
        const had = await rec.get("config", "holding_team");
        if (had)
            return had;
        const t = await gql("mutation($n: String!) { createTeam(name: $n) { id } }", {
            n: `${o.brand} accounts`,
        });
        await rec.put("config", "holding_team", t.createTeam.id);
        return t.createTeam.id;
    }
    async function team(teamId) {
        return ((await rec.get("team", teamId)) ??
            no("NOT_FOUND", "the extension did not make this team"));
    }
    async function user(userId) {
        return ((await rec.get("user", userId)) ??
            no("NOT_FOUND", "the extension did not make this user"));
    }
    async function appRec(appId) {
        return ((await rec.get("app", appId)) ??
            no("NOT_FOUND", "the extension did not make this App"));
    }
    // The Apps a service is: one, or every App of the team.
    async function appsOfTarget(t) {
        if ("appId" in t)
            return [await appRec(t.appId)];
        await team(t.teamId);
        return (await rec.list("app")).filter((a) => a.teamId === t.teamId);
    }
    async function service(t) {
        return ((await rec.get("service", keyOf(t))) ?? {
            key: keyOf(t),
            state: "active",
            deleteAfter: null,
        });
    }
    const setService = (s) => rec.put("service", s.key, s);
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
