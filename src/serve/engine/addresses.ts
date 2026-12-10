import { randomUUID } from "node:crypto";
import type { IpAddress, IpAssignment, IpKind, ServiceTarget } from "../../v1/types.js";
import { lit } from "../graphql.js";
import { type IpRec, no, now } from "./records.js";
import type { EngineState } from "./state.js";

// The address pool: shared and dedicated addresses per server, and who held which one when.
export function addresses(s: EngineState) {
  const { o, gql, rec, servers, appRec, appBySlug } = s;

  async function pool(): Promise<IpRec[]> {
    const known = new Map((await rec.list<IpRec>("ip")).map((a) => [a.address, a]));
    for (const s of await servers()) {
      const fresh = [
        ...(s.ip ? [{ address: s.ip, pool: "shared" as const }] : []),
        ...(o.extraAddresses?.[s.name] ?? []).map((address) => ({ address, pool: "out" as const })),
      ];
      for (const f of fresh) {
        const was = known.get(f.address);
        // A free address moved to another server by the admin follows it; one in use waits.
        if (was && (was.serverId === s.id || was.assignedTo)) continue;
        const r: IpRec = was
          ? { ...was, serverId: s.id }
          : { ...f, serverId: s.id, assignedTo: null, assignedAt: null };
        await rec.put("ip", r.address, r);
        known.set(r.address, r);
      }
    }
    return [...known.values()];
  }

  // A dedicated address gets a deplo.site name that resolves to it, so the App answers there.
  async function nameApp(appId: string, address: string): Promise<string> {
    const a = await appRec(appId);
    const name = `${a.slug}.${hostLabel(address)}.deplo.site`;
    // Routed like the App's own address: a stack needs to know which container answers.
    const { domains } = await gql<{
      domains: {
        primary: boolean | null;
        service: string | null;
        port: number | null;
        certProvider: string | null;
      }[];
    }>(
      `{ domains(appId: ${lit(appId)}) { primary service port certProvider } }`,
      {},
      a.teamId,
    ).catch(() => ({
      domains: [],
    }));
    const own = domains.find((x) => x.primary) ?? domains[0];
    const c = own?.service
      ? { service: own.service, port: own.port, certProvider: own.certProvider }
      : null;
    const d = await gql<{ addDomain: { id: string } }>(
      `mutation($n: String!, $c: DomainConfigInput) { addDomain(appId: ${lit(appId)}, name: $n, config: $c) { id } }`,
      { n: name, c },
      a.teamId,
    );
    await rec.put("ipdomain", address, { id: d.addDomain.id, teamId: a.teamId });
    return `https://${name}`;
  }

  async function assign(
    target: ServiceTarget,
    kind: IpKind,
    serverId: string,
  ): Promise<{ address: string; url: string | null }> {
    const all = await pool();
    const appId = "appId" in target ? target.appId : null;
    const teamId = "teamId" in target ? target.teamId : (await appRec(target.appId)).teamId;
    if (appId)
      for (const a of all)
        if (a.pool === "dedicated" && a.assignedTo?.appId === appId) await release(a.address);
    let address: string;
    if (kind === "shared")
      address =
        all.find((a) => a.serverId === serverId && a.pool === "shared")?.address ??
        no("CONFLICT", "this server has no shared address");
    else {
      const free =
        all.find((a) => a.serverId === serverId && a.pool === "dedicated" && !a.assignedTo) ??
        no("CONFLICT", "this server has no free dedicated address");
      await rec.put("ip", free.address, {
        ...free,
        assignedTo: { teamId, appId },
        assignedAt: now(),
      });
      address = free.address;
    }
    const h: IpAssignment = { address, serverId, kind, teamId, appId, from: now(), to: null };
    await rec.put("iphist", `${h.from}:${randomUUID()}`, h);
    if (!appId) return { address, url: null };
    if (kind === "dedicated") return { address, url: await nameApp(appId, address) };
    const a = await appRec(appId);
    return { address, url: (await appBySlug(a.teamId, a.slug))?.productionUrl ?? null };
  }

  async function release(address: string): Promise<void> {
    const a = await rec.get<IpRec>("ip", address);
    if (a?.assignedTo) await rec.put("ip", address, { ...a, assignedTo: null, assignedAt: null });
    const d = await rec.take<{ id: string; teamId: string }>("ipdomain", address);
    if (d) await gql(`mutation { removeDomain(id: ${lit(d.id)}) }`, {}, d.teamId).catch(() => {});
    const hist = await o.sql.query("select id, data from engine_records where kind = 'iphist'");
    for (const r of hist) {
      const h = JSON.parse(r.data as string) as IpAssignment;
      if (h.address === address && !h.to)
        await rec.put("iphist", r.id as string, { ...h, to: now() });
    }
  }

  async function closeHistory(t: ServiceTarget): Promise<void> {
    const hist = await o.sql.query("select id, data from engine_records where kind = 'iphist'");
    for (const r of hist) {
      const h = JSON.parse(r.data as string) as IpAssignment;
      if (!h.to && ("appId" in t ? h.appId === t.appId : h.teamId === t.teamId))
        await rec.put("iphist", r.id as string, { ...h, to: now() });
    }
    for (const a of await rec.list<IpRec>("ip"))
      if (
        a.assignedTo &&
        ("appId" in t ? a.assignedTo.appId === t.appId : a.assignedTo.teamId === t.teamId)
      ) {
        await rec.put("ip", a.address, { ...a, assignedTo: null, assignedAt: null });
        await rec.del("ipdomain", a.address);
      }
  }

  const actions = {
    "ip.assign": (i: { target: ServiceTarget; kind: IpKind; serverId: string }) =>
      assign(i.target, i.kind, i.serverId),
    async "ip.release"(i: { address: string }) {
      await release(i.address);
      return { released: true };
    },
    async "ip.pool.read"(i: {
      serverId?: string;
      teamId?: string;
      limit?: number;
      offset?: number;
    }) {
      const rows = (await pool()).filter(
        (a) =>
          (!i.serverId || a.serverId === i.serverId) &&
          (!i.teamId || a.assignedTo?.teamId === i.teamId),
      );
      return rows.slice(i.offset ?? 0, (i.offset ?? 0) + (i.limit ?? 50));
    },
    async "ip.pool.write"(i: { address: string; pool: IpAddress["pool"] }) {
      const a =
        (await pool()).find((x) => x.address === i.address) ??
        no("NOT_FOUND", `${i.address} is on no server`);
      if (a.assignedTo) no("CONFLICT", `${i.address} is in use by a service`);
      const next = { ...a, pool: i.pool };
      await rec.put("ip", a.address, next);
      return next;
    },
    async "ip.history.read"(i: {
      address?: string;
      teamId?: string;
      limit?: number;
      offset?: number;
    }) {
      const rows = (await rec.list<IpAssignment>("iphist"))
        .filter(
          (h) => (!i.address || h.address === i.address) && (!i.teamId || h.teamId === i.teamId),
        )
        .sort((a, b) => (a.from < b.from ? 1 : -1));
      return rows.slice(i.offset ?? 0, (i.offset ?? 0) + (i.limit ?? 50));
    },
    async "abuse.lookup"(i: { address: string; at: string }) {
      const at = i.at;
      const hits = (await rec.list<IpAssignment>("iphist")).filter(
        (h) => h.address === i.address && h.from <= at && (!h.to || h.to >= at),
      );
      return {
        matches: hits.map((h) => ({
          address: h.address,
          teamId: h.teamId,
          appId: h.appId,
          from: h.from,
          to: h.to,
          evidence: [`${h.from} ${h.address} assigned to ${h.appId ?? h.teamId}`],
        })),
      };
    },
  };

  return { pool, assign, release, closeHistory, actions };
}

export type Addresses = ReturnType<typeof addresses>;

// deplo.site's label for an address: 1-2-3-4, or deplo-v6-2a07-0-...-1 with every group written out.
export function hostLabel(address: string): string {
  if (!address.includes(":")) return address.replaceAll(".", "-");
  const [head = "", tail = ""] = address.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = address.includes("::")
    ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t]
    : h;
  return `deplo-v6-${groups.map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join("-")}`;
}
