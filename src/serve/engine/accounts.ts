import { randomBytes, randomUUID } from "node:crypto";
import type { IpAssignment, Quota } from "../../v1/types.js";
import { lit } from "../graphql.js";
import {
  type AppRec,
  fits,
  type LinkRec,
  limitsOf,
  no,
  now,
  type OutboxRec,
  type TeamRec,
  type UserRec,
} from "./records.js";
import type { EngineState } from "./state.js";

// The customer's account and team, and how they first get in: the activation link and the outbox.
export function accounts(s: EngineState) {
  const { o, gql, either, rec, holdingTeam, members, team, user } = s;

  const actions = {
    async "users.provision"(i: { email: string; name: string; locale?: string }) {
      const email = i.email.trim().toLowerCase();
      const had = await rec.get<string>("email", email);
      if (had) return { userId: had, created: false };
      const holding = await holdingTeam();
      const mint = "mutation($i: MintRegistrationLinkInput!) { mintRegistrationLink(input: $i) }";
      const link = await either<{ mintRegistrationLink: string }>("mintRegistrationLink", [
        [
          mint,
          { i: { mode: "existing_teams", teamAssignments: [{ teamId: holding, rank: "viewer" }] } },
        ],
        [
          mint,
          { i: { mode: "existing_teams", teamAssignments: [{ teamId: holding, role: "viewer" }] } },
        ],
      ]);
      const token = link.mintRegistrationLink.split("/").pop() as string;
      const base =
        email
          .split("@")[0]
          ?.replace(/[^a-z0-9]/g, "")
          .slice(0, 20) || "user";
      const r = await o.publicGql<{ registerThroughLink: { viewer: { id: string } | null } }>(
        "mutation($e: String!, $n: String!, $p: String!, $t: String!, $u: String!) { registerThroughLink(email: $e, name: $n, password: $p, token: $t, username: $u) { viewer { id } } }",
        {
          e: email,
          n: i.name,
          p: `Aa1!${randomBytes(18).toString("base64url")}`,
          t: token,
          u: `${base}-${randomBytes(3).toString("hex")}`,
        },
      );
      const userId = r.registerThroughLink.viewer?.id ?? no("UNAVAILABLE", "Deplo made no account");
      await rec.put("user", userId, {
        userId,
        email,
        name: i.name,
        locale: i.locale ?? null,
        createdAt: now(),
        active: false,
      } satisfies UserRec);
      await rec.put("email", email, userId);
      s.forgetUsers();
      return { userId, created: true };
    },
    async "users.update"(i: { userId: string; email?: string; name?: string; locale?: string }) {
      const u = await user(i.userId);
      if (i.email && i.email !== u.email) {
        await rec.del("email", u.email);
        await rec.put("email", i.email.toLowerCase(), u.userId);
      }
      await rec.put("user", u.userId, { ...u, ...i, email: (i.email ?? u.email).toLowerCase() });
      return { userId: u.userId };
    },
    async "users.activation_link"(i: { userId: string; validDays?: number }) {
      const u = await user(i.userId);
      if (u.active) no("CONFLICT", "this account is already active");
      const token = randomBytes(24).toString("base64url");
      const expiresAt = new Date(Date.now() + (i.validDays ?? 7) * 86_400_000).toISOString();
      await rec.put("link", token, {
        token,
        userId: u.userId,
        expiresAt,
        usedAt: null,
      } satisfies LinkRec);
      return { url: `${o.publicUrl.replace(/\/$/, "")}/activate/${token}`, expiresAt };
    },
    // Deplo has no sign-in by link yet, so the link opens this Shell, for one minute and once.
    async "users.sso_link"(i: { userId: string; teamId: string }) {
      const u = await user(i.userId);
      if ((await team(i.teamId)).owner !== u.userId) no("FORBIDDEN", "this team is not theirs");
      const token = randomBytes(24).toString("base64url");
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      await rec.put("sso", token, { token, userId: u.userId, teamId: i.teamId, expiresAt });
      return { url: `${o.publicUrl.replace(/\/$/, "")}/sso/${token}`, expiresAt };
    },
    async "users.export"(i: { userId: string }) {
      const u = await user(i.userId);
      const teams = (await rec.list<TeamRec>("team")).filter((t) => t.owner === u.userId);
      const ids = new Set(teams.map((t) => t.teamId));
      return {
        user: {
          id: u.userId,
          email: u.email,
          name: u.name,
          locale: u.locale,
          createdAt: u.createdAt,
          lastSignInAt: null,
        },
        teams: teams.map((t) => ({ id: t.teamId, name: t.name, role: "owner" })),
        activity: [],
        addresses: (await rec.list<IpAssignment>("iphist")).filter((h) => ids.has(h.teamId)),
      };
    },
    async "teams.provision"(i: {
      name: string;
      ownerUserId: string;
      quota: Quota;
      ceiling: string[];
    }) {
      await user(i.ownerUserId);
      const t = await gql<{ createTeam: { id: string } }>(
        "mutation($n: String!) { createTeam(name: $n) { id } }",
        { n: i.name },
      );
      const teamId = t.createTeam.id;
      // A failed step takes the new team with it: the caller never learns its id.
      try {
        await rec.put("team", teamId, {
          teamId,
          name: i.name,
          owner: i.ownerUserId,
          quota: i.quota,
          ceiling: i.ceiling,
        } satisfies TeamRec);
        const add = "mutation($i: AddMemberInput!) { addExistingMember(input: $i) { userId } }";
        const member = { userId: i.ownerUserId, capabilities: i.ceiling };
        await either(
          "addExistingMember",
          [
            [add, { i: { ...member, teamId, rank: "member" } }],
            [add, { i: { ...member, role: "member" } }],
          ],
          teamId,
        );
        // A second team, or a user who already left the holding team, has nothing to remove there.
        const holding = await holdingTeam();
        if ((await members(holding)).some((m) => m.userId === i.ownerUserId))
          await either(
            "removeMember",
            [
              [`mutation { removeMember(teamId: ${lit(holding)}, userId: ${lit(i.ownerUserId)}) }`],
              [`mutation { removeMember(userId: ${lit(i.ownerUserId)}) }`],
            ],
            holding,
          );
      } catch (e) {
        await gql(`mutation { deleteTeam(teamId: ${lit(teamId)}) }`, {}, teamId).catch(() => {});
        await rec.del("team", teamId);
        throw e;
      }
      return { teamId };
    },
    async "teams.rename"(i: { teamId: string; name: string; from?: string }) {
      const t = await team(i.teamId);
      if (i.from !== undefined && t.name !== i.from) return { renamed: false };
      await gql(
        "mutation($i: UpdateTeamInput!) { updateTeam(input: $i) { id } }",
        { i: { name: i.name } },
        i.teamId,
      );
      await rec.put("team", t.teamId, { ...t, name: i.name });
      return { renamed: true };
    },
    async "teams.quota.write"(i: { teamId: string; quota: Quota }) {
      const t = await team(i.teamId);
      const used = limitsOf((await rec.list<AppRec>("app")).filter((a) => a.teamId === i.teamId));
      if (!fits(i.quota, used)) no("CONFLICT", "the team already uses more than this quota");
      await rec.put("team", t.teamId, { ...t, quota: i.quota });
      return { teamId: i.teamId };
    },
    async "email.send"(i: { userId: string; subject: string; text: string }) {
      const u = await user(i.userId);
      const m: OutboxRec = {
        id: `mail_${randomUUID()}`,
        at: now(),
        to: u.email,
        subject: i.subject,
        text: i.text,
      };
      await rec.put("outbox", `${m.at}:${m.id}`, m);
      return { accepted: true };
    },
  };

  return {
    actions,
    outbox: async () => (await rec.list<OutboxRec>("outbox")).reverse(),
    // The person behind a sign-in link, with the link's team first; the link is gone after this.
    async signInByLink(token: string) {
      const l =
        (await rec.take<{ userId: string; teamId: string; expiresAt: string }>("sso", token)) ??
        no("NOT_FOUND", "this link is not valid or was used");
      if (l.expiresAt < now()) no("CONFLICT", "this link ran out: ask for a new one");
      if ((await s.users()).find((x) => x.userId === l.userId)?.suspended ?? true)
        no("FORBIDDEN", "this account cannot sign in");
      const u = await user(l.userId);
      const teams = (await rec.list<TeamRec>("team"))
        .filter((t) => t.owner === u.userId)
        .sort((a, b) => Number(b.teamId === l.teamId) - Number(a.teamId === l.teamId))
        .map((t) => ({ id: t.teamId, name: t.name, rank: "member" }));
      return { id: u.userId, name: u.name, locale: u.locale ?? "en", admin: false, teams };
    },
    sessions: {
      get: (sid: string) => rec.get<{ exp: number }>("session", sid),
      put: (sid: string, s: { exp: number }) => rec.put("session", sid, s),
      del: (sid: string) => rec.del("session", sid),
      async sweep() {
        for (const [id, x] of await rec.entries<{ exp: number }>("session"))
          if (x.exp < Date.now()) await rec.del("session", id);
      },
    },
    // The person's half of an activation link: their own password, set through the admin API.
    async activate(token: string, password: string): Promise<void> {
      const l =
        (await rec.get<LinkRec>("link", token)) ?? no("NOT_FOUND", "this link is not valid");
      if (l.usedAt || l.expiresAt < now()) no("CONFLICT", "this link was used or ran out");
      if (password.length < 12) no("BAD_INPUT", "use at least 12 characters");
      await gql("mutation($i: UpdateUserAdminInput!) { updateUserAdmin(input: $i) { userId } }", {
        i: { userId: l.userId, newPassword: password, suspended: false, isInstanceAdmin: false },
      });
      await rec.put("link", token, { ...l, usedAt: now() });
      const u = await user(l.userId);
      await rec.put("user", u.userId, { ...u, active: true });
    },
  };
}
