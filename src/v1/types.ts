import type { ActionName } from "./catalog.js";

export type AppStatus = "running" | "stopped" | "deploying" | "busy" | "error";

export interface App {
  id: string;
  slug: string;
  name: string;
  status: AppStatus;
  url: string | null;
  projectId: string | null;
  updatedAt: string;
}

export interface Deployment {
  id: string;
  status: "queued" | "building" | "success" | "failed" | "cancelled";
  createdAt: string;
  readyAt: string | null;
}

export interface Page {
  limit?: number;
  offset?: number;
}

// The actions whose input and output v1 has fixed; the rest of the catalog is untyped for now.
export interface TypedActions {
  "apps.list": { input: Page; output: App[] };
  "apps.read": {
    input: { appId: string };
    output: App & { latestDeployment: Deployment | null };
  };
  "apps.restart": { input: { appId: string }; output: { accepted: true } };
  "logs.read": {
    input: { appId: string; lines?: number; container?: string };
    output: { container: string; lines: string[]; truncated: boolean };
  };
}

export type ActionInput<A extends ActionName> = A extends keyof TypedActions
  ? TypedActions[A]["input"]
  : Record<string, unknown>;
export type ActionOutput<A extends ActionName> = A extends keyof TypedActions
  ? TypedActions[A]["output"]
  : unknown;
