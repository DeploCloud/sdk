import type { ActionName, InstanceActionName } from "./catalog.js";

export type Reach = "resource" | "team" | "instance";

// What the Giudice and the install screen know of one action (extension-permissions.md section 2).
export interface ActionMeta {
  // The one Deplo capability, or instance permission, the badge carries while the action runs.
  capability: string;
  reach: Reach;
  read: boolean;
  sensitive: boolean;
  // False when the action only makes sense with a person behind it (a console needs someone typing).
  alone: boolean;
  // The install screen's plain sentence; the exact name sits behind "Show details".
  says: string;
}

type Row = [capability: string, reach: Reach, flags: string, says: string];
// flags: r = read, s = sensitive, p = needs a person.
const row = ([capability, reach, flags, says]: Row): ActionMeta => ({
  capability,
  reach,
  read: flags.includes("r"),
  sensitive: flags.includes("s"),
  alone: !flags.includes("p"),
  says,
});

const ROWS: Record<ActionName | InstanceActionName, Row> = {
  "apps.list": ["view", "resource", "r", "Reads your apps"],
  "apps.read": ["view", "resource", "r", "Reads your apps"],
  "apps.create": ["create_apps", "resource", "", "Creates apps"],
  "apps.deploy": ["deploy_apps", "resource", "", "Deploys your apps"],
  "apps.redeploy": ["deploy_apps", "resource", "", "Deploys your apps"],
  "apps.deploy.cancel": ["deploy_apps", "resource", "", "Deploys your apps"],
  "apps.rollback": ["rollback_apps", "resource", "", "Rolls your apps back"],
  "apps.start": ["control_apps", "resource", "", "Starts, stops and restarts your apps"],
  "apps.stop": ["control_apps", "resource", "", "Starts, stops and restarts your apps"],
  "apps.restart": ["control_apps", "resource", "", "Starts, stops and restarts your apps"],
  "apps.configure": ["configure_apps", "resource", "", "Changes your apps' settings"],
  "apps.delete": ["delete_apps", "resource", "s", "Deletes apps"],
  "apps.move": ["move_apps", "team", "", "Moves apps between folders and teams"],
  "apps.console": ["open_app_console", "resource", "sp", "Opens a terminal in your apps"],
  "apps.previews.manage": ["manage_previews", "team", "", "Manages pull request previews"],
  "apps.crons.manage": ["manage_crons", "resource", "s", "Manages scheduled jobs"],
  "apps.security.ignore": ["ignore_security_updates", "resource", "s", "Hides security updates"],
  "domains.read": ["view", "resource", "r", "Reads your domains"],
  "domains.write": ["manage_domains", "resource", "", "Adds and changes domains"],
  "domains.delete": ["manage_domains", "resource", "", "Removes domains"],
  "apps.basic_auth.write": ["manage_basic_auth", "resource", "", "Changes password protection"],
  "apps.env.read": ["view", "resource", "r", "Reads variable names, values hidden"],
  "apps.env.write": ["manage_env", "resource", "", "Changes variables"],
  "apps.env.delete": ["manage_env", "resource", "", "Deletes variables"],
  "secrets.reveal": ["reveal_secrets", "resource", "rs", "Reads secret values in clear"],
  "databases.list": ["view", "team", "r", "Reads your databases"],
  "databases.read": ["view", "team", "r", "Reads your databases"],
  "databases.create": ["create_databases", "team", "", "Creates databases"],
  "databases.configure": ["configure_databases", "team", "", "Changes databases"],
  "databases.start": ["control_databases", "team", "", "Starts and stops databases"],
  "databases.stop": ["control_databases", "team", "", "Starts and stops databases"],
  "databases.restart": ["control_databases", "team", "", "Starts and stops databases"],
  "databases.delete": ["delete_databases", "team", "s", "Deletes databases and their data"],
  "databases.console": ["open_database_console", "team", "sp", "Opens a database console"],
  "backups.read": ["view", "resource", "r", "Reads your backups"],
  "backups.run": ["manage_backups", "resource", "", "Runs backups"],
  "backups.schedule.write": ["manage_backups", "resource", "", "Changes backup schedules"],
  "backups.restore": ["restore_backups", "resource", "s", "Restores backups over live data"],
  "backups.delete": ["delete_backups", "resource", "s", "Deletes backups"],
  "folders.create": ["create_folders", "team", "", "Creates folders"],
  "folders.organize": ["organize_folders", "team", "", "Renames and nests folders"],
  "folders.delete": ["delete_folders", "team", "", "Deletes folders"],
  "projects.create": ["create_projects", "team", "", "Creates projects"],
  "projects.organize": ["organize_projects", "team", "", "Renames projects"],
  "projects.delete": ["delete_projects", "team", "s", "Deletes projects"],
  "environments.manage": ["manage_environments", "team", "", "Manages environments"],
  "logs.read": ["view_logs", "resource", "r", "Reads logs"],
  "metrics.read": ["view_metrics", "resource", "r", "Reads metrics"],
  "monitoring.manage": ["manage_monitoring", "team", "", "Turns metrics history on and off"],
  "activity.read": ["view_activity", "resource", "r", "Reads the activity log"],
  "team.read": ["view", "team", "r", "Reads the team's name and settings"],
  "members.read": ["view", "team", "r", "Reads who is in the team"],
  "notifications.manage": ["manage_notifications", "team", "", "Changes notifications"],
  "registries.manage": ["manage_registries", "team", "", "Manages private registries"],
  "servers.read": ["view", "team", "r", "Reads the team's servers"],
  "servers.manage": ["manage_servers", "instance", "s", "Operates servers"],
  "templates.list": ["view", "team", "r", "Reads the app templates"],

  "users.provision": ["manage_users", "instance", "s", "Creates user accounts"],
  "users.update": ["manage_users", "instance", "s", "Changes the accounts it created"],
  "users.activation_link": ["manage_users", "instance", "s", "Makes activation links"],
  "users.sso_link": ["manage_users", "instance", "s", "Signs customers in with a link"],
  "users.export": ["view_users", "instance", "rs", "Exports what Deplo holds on a person"],
  "teams.provision": ["manage_users", "instance", "s", "Creates teams with a quota"],
  "teams.rename": ["manage_users", "instance", "", "Renames the teams it created"],
  "teams.quota.write": ["manage_team_limits", "instance", "s", "Changes team quotas"],
  "apps.provision_template": ["manage_services", "instance", "s", "Creates apps for customers"],
  "apps.limits.write": ["manage_team_limits", "instance", "s", "Changes an app's resources"],
  "jobs.read": ["manage_services", "instance", "r", "Follows the work it started"],
  "services.read": ["view_users", "instance", "r", "Reads the state of services"],
  "services.suspend": ["manage_services", "instance", "s", "Suspends services"],
  "services.unsuspend": ["manage_services", "instance", "s", "Reactivates services"],
  "services.terminate": ["manage_services", "instance", "s", "Closes and deletes services"],
  "services.cancel_termination": ["manage_services", "instance", "", "Restores closed services"],
  "services.move": ["manage_servers", "instance", "s", "Moves services to another server"],
  "placement.pick": ["view_servers", "instance", "r", "Picks the server with room"],
  "ip.assign": ["manage_ip_pool", "instance", "s", "Assigns IP addresses"],
  "ip.release": ["manage_ip_pool", "instance", "s", "Releases IP addresses"],
  "ip.pool.read": ["view_servers", "instance", "r", "Reads the IP addresses"],
  "ip.pool.write": ["manage_ip_pool", "instance", "s", "Changes which addresses are for sale"],
  "ip.history.read": ["view_servers", "instance", "r", "Reads who held each address"],
  "servers.capacity.read": ["view_servers", "instance", "r", "Reads what each server holds"],
  "usage.read": ["view_users", "instance", "r", "Reads usage"],
  "abuse.lookup": ["view_abuse_logs", "instance", "rs", "Finds who held an address"],
  "email.send": ["manage_users", "instance", "s", "Emails the users it created"],
  "setup.read": ["manage_instance_settings", "instance", "r", "Reads the panel's setup steps"],
};

export const ACTION_META = Object.fromEntries(
  Object.entries(ROWS).map(([k, r]) => [k, row(r)]),
) as Record<ActionName | InstanceActionName, ActionMeta>;

// Host calls: nothing in Deplo, so no capability on a badge; the Giudice still logs each one.
export const HOST_CALLS = {
  "db.select": { needs: ["storage.read", "storage.write"], read: true },
  "db.count": { needs: ["storage.read", "storage.write"], read: true },
  "db.insert": { needs: ["storage.write"], read: false },
  "db.update": { needs: ["storage.write"], read: false },
  "db.delete": { needs: ["storage.write"], read: false },
  "db.batch": { needs: ["storage.write"], read: false },
  "net.fetch": {
    needs: ["net.fetch", "net.fetch.configurable", "net.fetch.approved"],
    read: false,
  },
  "settings.read": { needs: [], read: true },
  "crypto.random": { needs: [], read: true },
  "crypto.sha256": { needs: [], read: true },
  "crypto.hmac": { needs: [], read: true },
  "locale.messages": { needs: [], read: true },
  "instance.info": { needs: [], read: true },
} as const satisfies Record<string, { needs: readonly string[]; read: boolean }>;
export type HostCallName = keyof typeof HOST_CALLS;

// Deplo permissions no badge ever carries, and why (EXT-10: each one is classified, or a test fails).
export const NOT_ON_A_BADGE: Record<string, string> = {
  manage_members: "an extension could raise itself through a member",
  manage_roles: "an extension could raise itself through a role",
  manage_team: "irreparable damage to the whole team",
  delete_team: "irreparable damage to the whole team",
  manage_tokens: "a second way into Deplo outside the Giudice",
  manage_mcp: "a second way into Deplo outside the Giudice",
  manage_git: "the team's external credentials",
  manage_backup_destinations: "the team's external credentials",
  move_databases: "moves data into another team",
  manage_branding: "people set the brand; an extension reads it through instance.info",
  manage_extensions: "an extension never installs another one",
  deplo_move: "moving the whole instance is a person's decision",
  view_staff: "staff accounts are outside every extension",
  manage_staff: "staff accounts are outside every extension",
  view_staff_log: "staff accounts are outside every extension",
};

// Deplo's capabilities flagged sensitive (CAPABILITY_META); a slot action guarded by one asks first.
export const SENSITIVE_CAPABILITIES = new Set([
  "delete_apps",
  "open_app_console",
  "manage_crons",
  "ignore_security_updates",
  "reveal_secrets",
  "delete_projects",
  "delete_databases",
  "move_databases",
  "open_database_console",
  "restore_backups",
  "delete_backups",
  "manage_backup_destinations",
  "manage_tokens",
  "manage_mcp",
  "manage_roles",
  "delete_team",
  "manage_servers",
  "manage_users",
  "manage_services",
  "manage_ip_pool",
  "manage_team_limits",
  "view_abuse_logs",
]);
