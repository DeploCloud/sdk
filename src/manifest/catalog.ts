// The public half of the extension catalog. Mirrors lib/extensions/catalog.ts in Deplo,
// which keeps the mapping to capability and reach and tests that both lists match.

/** Every Deplo action an extension can declare in `permissions`. */
export const EXTENSION_ACTIONS = [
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
] as const;

/** Permissions that touch no Deplo resource. */
export const EXTENSION_ONLY_PERMISSIONS = [
  "storage.read",
  "storage.write",
  "cron",
  "ui.toast",
  /** Only with a profile: the origins approved with destinations.approve. */
  "net.fetch.approved",
] as const;

/** The same, with a parameter after a colon: `net.fetch: hooks.slack.com`. */
export const PARAMETRIZED_PERMISSIONS = [
  "net.fetch",
  "net.fetch.configurable",
  "events.subscribe",
  "ui.slot",
] as const;

// Mirrors ALL_CAPABILITIES in Deplo's lib/types/identity.ts.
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

/** Deplo capabilities never granted to an extension in v1: a manifest that asks for one does not install. */
export const NEVER_GRANTED = [
  "reveal_secrets",
  "manage_members",
  "manage_roles",
  "manage_team",
  "delete_team",
  "manage_tokens",
  "manage_mcp",
  "manage_git",
  "manage_backup_destinations",
  "move_databases",
] as const satisfies readonly DeploCapability[];

// Mirrors Deplo's lib/i18n/locales.ts.
export const LOCALES = ["en", "it", "es", "de", "fr", "pt-BR"] as const;

export type ExtensionAction = (typeof EXTENSION_ACTIONS)[number];
export type ExtensionOnlyPermission = (typeof EXTENSION_ONLY_PERMISSIONS)[number];
export type ParametrizedPermission = (typeof PARAMETRIZED_PERMISSIONS)[number];
export type DeploCapability = (typeof DEPLO_CAPABILITIES)[number];
