import { type ActionName, defineWorker, deplo, type FunctionContext } from "@deplocloud/sdk";
import { probe, runAll } from "./probe.js";

const appId = (ctx: FunctionContext) => {
  const id = (ctx.input as { appId?: unknown } | null)?.appId;
  if (typeof id !== "string") throw new Error("input needs an appId");
  return id;
};

// Every handler echoes its context, so the caller sees exactly what the host passed in.
export default defineWorker({
  onSchedule: {
    tick: async (ctx) => ({ ctx, results: await runAll(deplo) }),
  },
  onEvent: {
    "deployment.succeeded": (ctx) => ({ ctx }),
  },
  slots: {
    "app.sidebar": (ctx) => ({
      kind: "badges",
      items: [{ label: "Debug", value: ctx.appId ?? "no app", tone: "neutral" }],
    }),
  },
  functions: {
    "debug.inspect_app": async (ctx) => ({
      ctx,
      result: await probe(deplo, "apps.read", { appId: appId(ctx) }),
    }),
    "debug.run_all": async (ctx) => ({ ctx, results: await runAll(deplo) }),
    "debug.call": async (ctx) => {
      const { action, input } = (ctx.input ?? {}) as { action?: unknown; input?: unknown };
      if (typeof action !== "string") throw new Error("input needs an action name");
      const args = typeof input === "object" && input ? (input as Record<string, unknown>) : {};
      return { ctx, result: await probe(deplo, action as ActionName, args) };
    },
    "debug.restart_app": async (ctx) => ({
      ctx,
      result: await probe(deplo, "apps.restart", { appId: appId(ctx) }),
    }),
  },
});
