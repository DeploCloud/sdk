// Actions on Deplo an extension can request; the capability each one carries is Deplo's business.
export const ACTIONS = [
  "apps.list",
  "apps.read",
  "apps.create",
  "apps.deploy",
  "apps.redeploy",
  "apps.deploy.cancel",
  "apps.rollback",
  "apps.start",
  "apps.stop",
  "apps.restart",
  "apps.configure",
  "apps.delete",
  "apps.move",
  "apps.console",
  "apps.previews.manage",
  "apps.crons.manage",
  "apps.security.ignore",
  "domains.read",
  "domains.write",
  "domains.delete",
  "apps.basic_auth.write",
  "apps.env.read",
  "apps.env.write",
  "apps.env.delete",
  "secrets.reveal",
  "databases.list",
  "databases.read",
  "databases.create",
  "databases.configure",
  "databases.start",
  "databases.stop",
  "databases.restart",
  "databases.delete",
  "databases.console",
  "backups.read",
  "backups.run",
  "backups.schedule.write",
  "backups.restore",
  "backups.delete",
  "folders.create",
  "folders.organize",
  "folders.delete",
  "projects.create",
  "projects.organize",
  "projects.delete",
  "environments.manage",
  "logs.read",
  "metrics.read",
  "monitoring.manage",
  "activity.read",
  "team.read",
  "members.read",
  "notifications.manage",
  "registries.manage",
  "servers.read",
  "servers.manage",
  "templates.list",
] as const;
export type ActionName = (typeof ACTIONS)[number];

// Instance-wide actions of the engine: only for a DeploCloud extension a profile preinstalls.
export const INSTANCE_ACTIONS = [
  "users.provision",
  "users.update",
  "users.activation_link",
  "users.sso_link",
  "users.export",
  "teams.provision",
  "teams.rename",
  "teams.quota.write",
  "apps.provision_template",
  "apps.limits.write",
  "jobs.read",
  "services.read",
  "services.suspend",
  "services.unsuspend",
  "services.terminate",
  "services.cancel_termination",
  "services.move",
  "placement.pick",
  "ip.assign",
  "ip.release",
  "ip.pool.read",
  "ip.pool.write",
  "ip.history.read",
  "servers.capacity.read",
  "usage.read",
  "abuse.lookup",
  "email.send",
  "setup.read",
] as const;
export type InstanceActionName = (typeof INSTANCE_ACTIONS)[number];

// Instance profiles chosen at install time; a profile preinstalls its DeploCloud extensions.
export const PROFILES = ["hosting"] as const;

// Permissions that touch nothing in Deplo, only the extension's own sandbox.
export const EXTENSION_PERMISSIONS = [
  "storage.read",
  "storage.write",
  "cron",
  "ui.toast",
  "http.inbound",
] as const;

// Written as "<name>: <argument>", e.g. "net.fetch: hooks.slack.com".
// net.fetch.approved names a purpose; each address under it is approved by a person, natively.
export const PARAMETRIZED_PERMISSIONS = [
  "net.fetch",
  "net.fetch.configurable",
  "net.fetch.approved",
  "events.subscribe",
  "ui.slot",
] as const;

// Deplo's capabilities, usable as the permission of an extension function.
export const DEPLO_CAPABILITIES = [
  "view",
  "create_apps",
  "deploy_apps",
  "rollback_apps",
  "control_apps",
  "configure_apps",
  "delete_apps",
  "move_apps",
  "open_app_console",
  "manage_previews",
  "manage_crons",
  "ignore_security_updates",
  "manage_domains",
  "manage_basic_auth",
  "manage_env",
  "reveal_secrets",
  "create_folders",
  "organize_folders",
  "delete_folders",
  "create_projects",
  "organize_projects",
  "delete_projects",
  "manage_environments",
  "create_databases",
  "configure_databases",
  "control_databases",
  "delete_databases",
  "move_databases",
  "open_database_console",
  "manage_backups",
  "restore_backups",
  "delete_backups",
  "manage_backup_destinations",
  "manage_registries",
  "manage_git",
  "manage_tokens",
  "manage_mcp",
  "manage_notifications",
  "view_logs",
  "view_metrics",
  "manage_monitoring",
  "view_activity",
  "manage_members",
  "manage_roles",
  "manage_team",
  "delete_team",
] as const;

// Deplo's instance permissions (instance roles), usable as the permission of a function.
export const DEPLO_INSTANCE_PERMISSIONS = [
  "view_servers",
  "manage_servers",
  "manage_ip_pool",
  "view_users",
  "manage_users",
  "manage_team_limits",
  "manage_services",
  "view_abuse_logs",
  "manage_instance_settings",
  "manage_branding",
  "manage_extensions",
  "deplo_move",
  "view_staff",
  "manage_staff",
  "view_staff_log",
] as const;

// Never usable by an extension, not even as the permission of a function (extension-permissions.md section 4).
export const NEVER_GRANTED = [
  "manage_members",
  "manage_roles",
  "manage_team",
  "delete_team",
  "manage_tokens",
  "manage_mcp",
  "manage_git",
  "manage_backup_destinations",
  "move_databases",
] as const satisfies readonly (typeof DEPLO_CAPABILITIES)[number][];

const PLAIN = new Set<string>([...ACTIONS, ...INSTANCE_ACTIONS, ...EXTENSION_PERMISSIONS]);
const ARG = /^[A-Za-z0-9._:/*-]+$/;

// Splits "net.fetch: example.com" into its name and argument; null when the permission is unknown.
export function parsePermission(raw: string): { name: string; arg: string | null } | null {
  const i = raw.indexOf(":");
  if (i === -1) return PLAIN.has(raw) ? { name: raw, arg: null } : null;
  const name = raw.slice(0, i).trim();
  const arg = raw.slice(i + 1).trim();
  if (!(PARAMETRIZED_PERMISSIONS as readonly string[]).includes(name)) return null;
  return ARG.test(arg) ? { name, arg } : null;
}
