import * as z from "zod";

// Deplo's canonical events: fired where dispatchAlert fires, with names and payloads of their own.
// A sensitive one says something about the instance's security; subscribing to it is shown as such.
const app = { teamId: z.string(), appId: z.string(), appName: z.string() };
const server = { serverId: z.string(), serverName: z.string() };

export const EVENTS = {
  "deployment.succeeded": {
    sensitive: false,
    payload: z.object({ ...app, deploymentId: z.string() }),
  },
  "deployment.failed": {
    sensitive: false,
    payload: z.object({ ...app, deploymentId: z.string(), reason: z.string() }),
  },
  "app.down": { sensitive: false, payload: z.object({ ...app, since: z.string() }) },
  "app.up": { sensitive: false, payload: z.object({ ...app, downForMs: z.number() }) },
  "backup.succeeded": {
    sensitive: false,
    payload: z.object({ teamId: z.string(), backupId: z.string(), sizeBytes: z.number() }),
  },
  "backup.failed": {
    sensitive: false,
    payload: z.object({ teamId: z.string(), backupId: z.string(), reason: z.string() }),
  },
  "certificate.expiring": {
    sensitive: false,
    payload: z.object({ ...app, domain: z.string(), expiresAt: z.string() }),
  },
  "server.offline": { sensitive: false, payload: z.object({ ...server, since: z.string() }) },
  "server.online": { sensitive: false, payload: z.object(server) },
  "server.disk_low": {
    sensitive: false,
    payload: z.object({ ...server, freeBytes: z.number(), totalBytes: z.number() }),
  },
  "security.update_available": {
    sensitive: true,
    payload: z.object({ ...app, image: z.string(), severity: z.string() }),
  },
  "security.login_new_device": {
    sensitive: true,
    payload: z.object({ userId: z.string(), at: z.string(), country: z.string().nullable() }),
  },
  "security.two_factor_disabled": {
    sensitive: true,
    payload: z.object({ userId: z.string(), at: z.string() }),
  },
  "security.token_created": {
    sensitive: true,
    payload: z.object({ userId: z.string(), teamId: z.string(), at: z.string() }),
  },
} as const satisfies Record<string, { sensitive: boolean; payload: z.ZodType }>;

export type EventName = keyof typeof EVENTS;
export type EventPayload<E extends EventName> = z.output<(typeof EVENTS)[E]["payload"]>;
export const isEvent = (n: string): n is EventName => Object.hasOwn(EVENTS, n);
