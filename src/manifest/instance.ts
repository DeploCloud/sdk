import * as z from "zod";
import { type DeploCapability, LOCALES } from "./catalog.js";
import type { Accepted, App } from "./writes.js";

// The instance actions: only for an extension of a profile, which ships signed inside Deplo.
// They stay out of EXTENSION_ACTIONS, so a manifest without `profile` cannot name one.

export const PROFILES = ["hosting"] as const;
export type Profile = (typeof PROFILES)[number];

export const INSTANCE_ACTIONS = [
  "users.provision",
  "users.read",
  "users.update",
  "users.activation_link",
  "users.login_link",
  "users.export",
  "teams.provision",
  "teams.rename",
  "teams.suspend",
  "teams.reactivate",
  "teams.close",
  "teams.cancel_close",
  "teams.ceiling",
  "teams.quota",
  "teams.smtp",
  "apps.provision_template",
  "apps.suspend",
  "apps.reactivate",
  "apps.close",
  "apps.cancel_close",
  "apps.move_server",
  "ip.pool.read",
  "ip.pool.set",
  "ip.subnets.read",
  "ip.subnets.set",
  "ip.subnets.remove",
  "ip.assign",
  "ip.release",
  "ip.history",
  "instance.teams.read",
  "servers.capacity",
  "usage.read",
  "templates.read",
  "abuse.search",
  "email.send",
  "destinations.approve",
  "hosting.settings.write",
  "servers.accept",
] as const;
export type InstanceAction = (typeof INSTANCE_ACTIONS)[number];

const id = z.string().min(1).max(100);
const name = z.string().trim().min(1).max(100);
const slug = z.string().min(1).max(80);
const email = z
  .string()
  .max(320)
  .regex(/^[^\s@]+@[^\s@]+$/, "must be an email address");
const locale = z.enum(LOCALES);
const ip = z.union([z.ipv4(), z.ipv6()], "must be an IP address");
const httpsUrl = z.url({ protocol: /^https$/ }).max(2048);
const preset = z.enum(["one_app", "managed"]);
const graceDays = z.number().int().min(0).max(365);
const logDays = z
  .number()
  .int()
  .min(1)
  .max(2 ** 31 - 1);
const origin = z
  .string()
  .max(2048)
  .refine(
    (o) => o.startsWith("https://") && URL.canParse(o) && new URL(o).origin === o,
    "must be https://host[:port], in lower case and without the standard port",
  );
const sold = (min: number, max: number) => z.number().int().min(min).max(max).nullable().optional();
const given = (v: object) => Object.values(v).filter((x) => x !== undefined).length;

const team = { teamId: id };
const app = { appId: id };
const server = { serverId: id };
const reason = { reason: z.string().max(500).optional() };
const suspension = { ...reason, payUrl: httpsUrl.nullable().optional() };
const closure = { ...reason, graceDays: graceDays.optional() };

export const instanceInputs = {
  /** A user with no password yet; an email already taken is CONFLICT. */
  "users.provision": z.strictObject({ email, name, locale }),
  /** Resolves to null when there is no such user. */
  "users.read": z
    .strictObject({ userId: id.optional(), email: email.optional() })
    .refine((v) => given(v) === 1, "give userId or email"),
  /** The email changes only before the user is activated. */
  "users.update": z
    .strictObject({
      userId: id,
      name: name.optional(),
      locale: locale.optional(),
      email: email.optional(),
    })
    .refine((v) => given(v) > 1, "give a name, a locale or an email"),
  /** A new link each time; with `send` Deplo emails it and does not answer it. */
  "users.activation_link": z.strictObject({ userId: id, send: z.boolean() }),
  /** A single-use link that opens a session on the team or on the App. */
  "users.login_link": z
    .strictObject({ userId: id, teamId: id.optional(), appId: id.optional() })
    .refine((v) => given(v) === 2, "give teamId or appId"),
  /** Paged: call again with the `cursor` it answered until that is null. */
  "users.export": z.strictObject({ userId: id, cursor: z.string().min(1).max(500).optional() }),
  "teams.provision": z.strictObject({
    name,
    ownerUserId: id,
    preset,
    deleteWhenEmpty: z.boolean(),
    /** Where its first App or database goes when nothing else says; Deplo picks when it has no room. */
    serverId: id.optional(),
  }),
  "teams.rename": z.strictObject({ ...team, name }),
  /** While the suspension lasts, again with a `payUrl` replaces the link, null removes it, none keeps it. */
  "teams.suspend": z.strictObject({ ...team, ...suspension }),
  "teams.reactivate": z.strictObject(team),
  /** On a team already closing it keeps the first date. */
  "teams.close": z.strictObject({ ...team, ...closure }),
  "teams.cancel_close": z.strictObject(team),
  /** null lifts the ceiling. */
  "teams.ceiling": z.strictObject({ ...team, preset: preset.nullable() }),
  /** The whole quota: a field left out is not sold, and null removes the quota. */
  "teams.quota": z.strictObject({
    ...team,
    quota: z
      .strictObject({
        cpuMillis: sold(10, 1_024_000),
        memoryMb: sold(64, 16_777_216),
        pids: sold(16, 4_194_304),
        diskGb: sold(1, 1_048_576),
        bandwidthMbit: sold(1, 1_000_000),
        maxApps: sold(0, 100_000),
        maxDatabases: sold(0, 100_000),
        backupGb: sold(1, 1_048_576),
        upgradeUrl: httpsUrl.nullable().optional(),
      })
      .nullable(),
  }),
  /** Port 25 out of the team's Apps. */
  "teams.smtp": z.strictObject({ ...team, open: z.boolean() }),
  /** Resolves to the App, not deployed; `inputs` holds what templates.read says the variant asks. */
  "apps.provision_template": z.strictObject({
    ...team,
    templateSlug: slug,
    variantSlug: slug.optional(),
    name: z.string().trim().min(1).max(60).optional(),
    serverId: id.optional(),
    inputs: z
      .record(
        z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, "must be the env of an input"),
        z.string().max(65536),
      )
      .optional(),
  }),
  /** `payUrl` as in teams.suspend. */
  "apps.suspend": z.strictObject({ ...app, ...suspension }),
  "apps.reactivate": z.strictObject(app),
  /** On an App already closing it keeps the first date. */
  "apps.close": z.strictObject({ ...app, ...closure }),
  "apps.cancel_close": z.strictObject(app),
  /** Resolves as soon as it starts: follow it with apps.read. */
  "apps.move_server": z.strictObject({ ...app, ...server }),
  "ip.pool.read": z.strictObject(server),
  /** null takes the address out of the pool; inside a subnet, it is left out of it. */
  "ip.pool.set": z.strictObject({
    ...server,
    address: ip,
    kind: z.enum(["shared", "dedicated"]).nullable(),
  }),
  "ip.subnets.read": z.strictObject(server),
  /**
   * Adds the subnet, or changes the use of one the server has. `dedicated` gives its addresses out one by
   * one, `team` keeps them all for `teamId`, or for nobody yet without it. A subnet with an address somebody
   * holds changes neither use nor team.
   */
  "ip.subnets.set": z
    .strictObject({
      ...server,
      cidr: z.union([z.cidrv4(), z.cidrv6()]),
      use: z.enum(["shared", "dedicated", "team"]),
      teamId: id.optional(),
    })
    .refine((v) => !v.teamId || v.use === "team", "teamId goes with the use team"),
  /** Refused while somebody holds one of its addresses. */
  "ip.subnets.remove": z.strictObject({ ...server, cidr: z.union([z.cidrv4(), z.cidrv6()]) }),
  /** With `appId`, only that App publishes on it and leaves from it. */
  "ip.assign": z.strictObject({
    ...server,
    address: ip,
    ...team,
    appId: id.optional(),
    billingClientRef: z.string().min(1).max(200).optional(),
  }),
  "ip.release": z.strictObject({ assignmentId: id }),
  "ip.history": z
    .strictObject({ serverId: id.optional(), address: ip.optional() })
    .refine((v) => given(v) > 0, "give a serverId or an address"),
  /** With `teamId`, that team alone and its Apps. */
  "instance.teams.read": z.strictObject({
    teamId: id.optional(),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).max(10_000).default(0),
  }),
  "servers.capacity": z.strictObject({}),
  /**
   * The current month unless `month` says the previous one, of which only the traffic is kept.
   * With `appId`, an App of the team, its own numbers come too.
   */
  "usage.read": z.strictObject({
    ...team,
    appId: id.optional(),
    month: z.enum(["current", "previous"]).optional(),
  }),
  "templates.read": z.strictObject({ templateSlug: slug.optional() }),
  "abuse.search": z.strictObject({
    ip,
    at: z.iso.datetime({ offset: true }),
    windowMinutes: z.number().int().min(1).max(1440),
    port: z.number().int().min(1).max(65535).optional(),
    host: z.string().min(1).max(253).optional(),
  }),
  /** Only to a user of this Deplo, or to the person whose click runs the worker. */
  "email.send": z.strictObject({
    to: email,
    subject: z
      .string()
      .trim()
      .max(200)
      .regex(/^[^\r\n]+$/, "must be one line of text"),
    text: z.string().min(1).max(100_000),
  }),
  /** Where net.fetch.approved may go. `approve` needs a click, a private address an instance admin's. */
  "destinations.approve": z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("approve"), origin, allowPrivate: z.boolean().optional() }),
    z.strictObject({ op: z.literal("remove"), origin }),
    z.strictObject({ op: z.literal("list") }),
  ]),
  /** Reads the settings too: with `write`, only the fields given change. */
  "hosting.settings.write": z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("read") }),
    z
      .strictObject({
        op: z.literal("write"),
        graceDays: graceDays.optional(),
        connectionLogDays: logDays.optional(),
        accessLogDays: logDays.optional(),
        cpuOvercommit: z.number().min(1).max(32).optional(),
      })
      .refine((v) => given(v) > 1, "give at least one setting"),
  ]),
  /** Whether a server that cannot keep container users apart may still run customers' Apps. */
  "servers.accept": z.strictObject({ ...server, accepted: z.boolean() }),
} as const satisfies Record<InstanceAction, z.ZodType>;

export type InstanceInput<A extends InstanceAction> = z.input<(typeof instanceInputs)[A]>;

type Locale = (typeof LOCALES)[number];

/** A link that opens an account: hand it over, never store it. */
export interface AccountLink {
  url: string;
  expiresAt: string;
}

export interface InstanceUser {
  userId: string;
  name: string;
  email: string;
  /** null follows the browser. */
  locale: Locale | null;
  /** They have chosen a password. */
  activated: boolean;
  /** An instance admin, or anyone with a permission of reach `instance`. */
  staff: boolean;
}

/** What Deplo keeps about a user, one page of activity at a time: never a secret. */
export interface UserExport {
  account: {
    userId: string;
    name: string;
    username: string;
    email: string;
    locale: Locale | null;
    createdAt: string;
  };
  teams: { teamId: string; name: string; role: "owner" | "member" | "viewer" }[];
  /** Of the teams they own. */
  activity: {
    id: string;
    teamId: string;
    type: string;
    message: string;
    actor: string;
    appId: string | null;
    databaseId: string | null;
    createdAt: string;
  }[];
  /** The dedicated addresses of the teams they own. */
  addresses: {
    address: string;
    teamId: string;
    teamName: string;
    appId: string | null;
    appName: string | null;
    assignedAt: string;
    releasedAt: string | null;
  }[];
  cursor: string | null;
}

/** What a team was sold; null is not sold. */
export interface TeamQuota {
  cpuMillis: number | null;
  memoryMb: number | null;
  pids: number | null;
  diskGb: number | null;
  bandwidthMbit: number | null;
  maxApps: number | null;
  maxDatabases: number | null;
  backupGb: number | null;
  upgradeUrl: string | null;
}

export interface PoolAddress {
  address: string;
  family: "ipv4" | "ipv6";
  /** null: the server has it, but it is not in the pool. */
  kind: "shared" | "dedicated" | null;
  onServer: boolean;
  /** The server goes out from it, and so does every team with no address of its own there. */
  usual: boolean;
  /** The subnet it is in, as `ip.subnets.read` names it. Of a dedicated one, some free addresses come too, that the server takes when they are given. */
  subnet: string | null;
  holder: {
    assignmentId: string;
    teamId: string;
    teamName: string;
    appId: string | null;
    appName: string | null;
    assignedAt: string;
  } | null;
}

export interface IpSubnet {
  /** Without host bits: `203.0.113.0/29`. */
  cidr: string;
  family: "ipv4" | "ipv6";
  use: "shared" | "dedicated" | "team";
  /** Whose it is, with the use `team`: null while it waits for one. Its Apps take the addresses they need. */
  team: { id: string; name: string } | null;
  /** Never given: at first the network, the gateway and the broadcast, when the server itself is in the subnet. */
  leftOut: string[];
  /** Addresses that can be given, less those left out; null past 2^32. */
  size: number | null;
  held: number;
  nextFree: string | null;
}

export interface IpAssignment {
  id: string;
  serverId: string;
  address: string;
  teamId: string;
  teamName: string;
  appId: string | null;
  appName: string | null;
  billingClientRef: string | null;
  assignedBy: string;
  assignedAt: string;
  releasedBy: string | null;
  releasedAt: string | null;
}

interface LifecycleState {
  suspendedAt: string | null;
  suspendedReason: string | null;
  suspendedPayUrl: string | null;
  closesAt: string | null;
  /** Names of what a suspension could not stop yet. */
  pendingStops: string[];
}

export interface InstanceApp extends LifecycleState {
  id: string;
  name: string;
  slug: string;
  url: string | null;
  serverId: string;
  status: App["status"];
}

export interface InstanceTeam extends LifecycleState {
  id: string;
  name: string;
  slug: string;
  /** null when its owner's account is gone. */
  ownerUserId: string | null;
  memberCount: number;
  appCount: number;
  databaseCount: number;
  /** null when the team has no ceiling. */
  ceiling: DeploCapability[] | null;
  quota: TeamQuota | null;
  deleteWhenEmpty: boolean;
  smtpOpen: boolean;
  /** Only when the input named the team. */
  apps?: InstanceApp[];
}

export interface ServerCapacity {
  serverId: string;
  name: string;
  /** What is left to sell, below zero when oversold; null while the server's size is unknown. */
  room: { cpuMillis: number; memoryMb: number; diskGb: number } | null;
  /** null while the server has not said. */
  sharedUserIds: boolean | null;
  accepted: boolean;
  online: boolean;
}

/**
 * null is "not measured", never 0: an older server agent measures the disk and not the traffic. Of the
 * previous month only the traffic is kept.
 */
export interface AppUsage {
  cpuMillis: number | null;
  memoryBytes: number | null;
  diskBytes: number | null;
  trafficInBytes: number | null;
  trafficOutBytes: number | null;
  sampledAt: string | null;
}

export interface TeamUsage {
  quota: TeamQuota | null;
  /** null while nothing has measured the team. Of the previous month only the traffic is kept. */
  usage: {
    cpuMillis: number | null;
    memoryBytes: number | null;
    diskBytes: number | null;
    trafficInBytes: number;
    trafficOutBytes: number;
    sampledAt: string | null;
  } | null;
  /** Of the backups kept now; null for the previous month. */
  backupBytes: number | null;
  appCount: number;
  databaseCount: number;
  /** Only when the input named the App. */
  app?: AppUsage;
}

export interface InstanceTemplate {
  slug: string;
  name: string;
  variants: {
    slug: string;
    name: string;
    /** It opens a port of the server, so its team needs an address to open it on. */
    publishesPorts: boolean;
    inputs: { env: string; label: string; help: string; secret: boolean }[];
  }[];
}

/** One line of a server's logs: a connection out of an App, or a visit to one. */
export type AbuseRow =
  | {
      kind: "connection";
      at: string;
      serverName: string;
      protocol: string;
      sourceIp: string;
      sourcePort: number;
      destinationIp: string;
      destinationPort: number;
      egressIp: string;
      /** Names as Docker had them then: all there is to go by when no App is recognised. */
      container?: string;
      network?: string;
    }
  | {
      kind: "visit";
      at: string;
      serverName: string;
      host: string;
      method: string;
      path: string;
      status: number;
      clientIp: string;
      /** The Traefik router that answered. */
      router?: string;
    };

export interface AbuseServer {
  serverId: string;
  serverName: string;
}

export interface AbuseMatch {
  /** null: nothing says whose the rows are. */
  teamId: string | null;
  /** Its name then, for a team deleted since; null when nothing kept it. */
  teamName: string | null;
  /** The team the App belongs to today, when that is another one. */
  nowTeamId: string | null;
  nowTeamName: string | null;
  appId: string | null;
  /** The App's name, or the database's. */
  name: string | null;
  /** Nothing in the rows proves the team: it is only who owns the App or the database today. */
  ownerToday: boolean;
  /** Whose the address was at the rows' time; null when the log does not say which address it was. */
  address: "own" | "shared" | "other" | null;
  /** From when to when the address was the team's alone; `until` null: it still is. */
  since: string | null;
  until: string | null;
  rows: AbuseRow[];
}

export interface AbuseResult {
  /** Who had the address at the time asked comes first, even with no row. */
  matches: AbuseMatch[];
  /** How many servers had the address in the window, or have it today. */
  searched: number;
  /** stopped: it answered, then no more, so its rows are only some. With searched 0: it could not say if the address is its own. */
  unreachable: (AbuseServer & {
    reason: "offline" | "stopped" | "outdated" | "removed";
  })[];
  /** Their logs do not cover the whole window. */
  incomplete: AbuseServer[];
  /** Their agent could not keep every row since it started, maybe not in this window. */
  lost: AbuseServer[];
  /** Their log reached its ceiling and dropped days the settings still keep. */
  trimmed: AbuseServer[];
  /** They do not have the address on themselves, so their log cannot be searched by it. */
  unseen: AbuseServer[];
  /** The address joined their pool after the window: it may have been elsewhere then. */
  addedLater: AbuseServer[];
  /** There is more than was read; the rows are the nearest to the time asked. */
  truncated: boolean;
}

export interface ApprovedDestination {
  origin: string;
  private: boolean;
  approvedAt: string;
}

export interface HostingSettings {
  graceDays: number;
  connectionLogDays: number;
  accessLogDays: number;
  cpuOvercommit: number;
  /** The panel's address, with no trailing slash. */
  panelUrl: string;
  /** The panel has a brand of its own. */
  brandSet: boolean;
  /** New Apps are named in a domain of its own. */
  appsZoneSet: boolean;
  /** Deplo can send email. */
  emailSet: boolean;
}

/** What each instance action resolves to. */
export interface InstanceOutputs {
  "users.provision": { userId: string };
  "users.read": InstanceUser | null;
  "users.update": null;
  "users.activation_link": AccountLink | { sent: true; expiresAt: string };
  "users.login_link": AccountLink;
  "users.export": UserExport;
  "teams.provision": { teamId: string; slug: string };
  "teams.rename": null;
  // Accepted: the state is written, and the containers and ports follow after the answer.
  /** What has not stopped yet is in `pendingStops` of instance.teams.read. */
  "teams.suspend": Accepted;
  "teams.reactivate": Accepted;
  "teams.close": Accepted & { closesAt: string };
  "teams.cancel_close": Accepted;
  "teams.ceiling": null;
  "teams.quota": TeamQuota | null;
  /** Names of the servers that did not take it now: each does at its next link, or the team's next deploy there. */
  "teams.smtp": { notApplied: string[] };
  "apps.provision_template": App;
  "apps.suspend": Accepted;
  "apps.reactivate": Accepted;
  "apps.close": Accepted & { closesAt: string };
  "apps.cancel_close": Accepted;
  "apps.move_server": Accepted;
  "ip.pool.read": PoolAddress[];
  "ip.pool.set": null;
  "ip.subnets.read": IpSubnet[];
  "ip.subnets.set": null;
  "ip.subnets.remove": null;
  "ip.assign": Accepted & { assignmentId: string };
  "ip.release": Accepted;
  /** Newest first, the last 200 only: older ones are left out with no sign. */
  "ip.history": IpAssignment[];
  "instance.teams.read": InstanceTeam[];
  "servers.capacity": ServerCapacity[];
  "usage.read": TeamUsage;
  "templates.read": InstanceTemplate[];
  "abuse.search": AbuseResult;
  "email.send": null;
  /** Every approved origin, whatever the `op`. */
  "destinations.approve": ApprovedDestination[];
  /** `notApplied`: names of the servers that did not take the new log days now; each does at its next link. */
  "hosting.settings.write": HostingSettings & { notApplied: string[] };
  "servers.accept": null;
}
