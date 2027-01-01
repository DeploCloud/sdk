// The v1 events: Deplo translates its own alerts into these names, so an alert it renames or drops
// inside never changes what an extension receives. Deplo's lib/extensions/events.ts holds the map.
// The `state_changed` ones are no alert: Deplo sends them as it writes the change.

/** Every event an extension can declare as `events.subscribe: <event>`. */
export const EVENTS = [
  "deployment.failed",
  "deployment.succeeded",
  "deployment.interrupted",
  "git.connection_failing",
  "git.access_missing",
  "app.crash_loop",
  "app.unresponsive",
  "app.restarts_paused",
  "app.out_of_memory",
  "app.security_update_available",
  // Suspended, reactivated, closing or no longer, deleted, or moved to another team or server.
  "app.state_changed",
  "cron.failed",
  "cron.succeeded",
  "cron.lost",
  "database.ready",
  "database.failed",
  "database.rebuilt",
  "database.deleted",
  "backup.succeeded",
  "backup.failed",
  "restore.succeeded",
  "restore.failed",
  "domain.certificate_expiring",
  "domain.dns_drift",
  "server.offline",
  "server.online",
  "server.unmanageable",
  "server.agent_incompatible",
  "server.resources_high",
  "server.ip_ports_not_moved",
  "server.disk_low",
  "server.cleanup_failed",
  "server.teardown_abandoned",
  "server.trust_changed",
  "server.identity_copied",
  "server.agent_certificate_failed",
  "deplo.update_available",
  "deplo.security_fix",
  "deplo.auto_updated",
  "deplo.auto_update_stopped",
  "member.joined",
  "member.removed",
  "member.access_changed",
  "token.created",
  "token.rotated",
  "token.revoked",
  "team.two_factor_policy_changed",
  "team.ownership_changed",
  // Suspended, reactivated, closing or no longer, or deleted, with every App in it.
  "team.state_changed",
  "team.usage_high",
  "login.failed",
] as const;
export type EventName = (typeof EVENTS)[number];

/** The security events: Deplo marks them on the install screen, and the marketplace reviews them harder. */
export const SENSITIVE_EVENTS = [
  "login.failed",
  "token.created",
  "token.rotated",
  "token.revoked",
  "member.joined",
  "member.removed",
  "member.access_changed",
  "team.two_factor_policy_changed",
  "team.ownership_changed",
  "server.trust_changed",
  "server.identity_copied",
  "server.agent_certificate_failed",
  "deplo.update_available",
  "deplo.security_fix",
  "deplo.auto_updated",
  "deplo.auto_update_stopped",
] as const satisfies readonly EventName[];

/** What an `events` handler receives: ids only, the rest is one declared read away. */
export interface EventPayload<E extends EventName = EventName> {
  event: E;
  /** ISO 8601. */
  at: string;
  /** The team it happened in; null for an event of a server or of the whole instance. */
  teamId: string | null;
  appId: string | null;
  serverId: string | null;
}
