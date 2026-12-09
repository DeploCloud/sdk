import * as z from "zod";

// Where Deplo's own pages leave room for an extension. The worker answers JSON; the core draws it.
const tone = z.enum(["neutral", "good", "warn", "bad"]);
const text = z.string().min(1).max(80);

const badges = z.object({
  kind: z.literal("badges"),
  items: z
    .array(
      z.object({ label: text, value: text.optional(), tone, hint: z.string().max(200).optional() }),
    )
    .max(4),
});
// A click runs the extension's function under that function's permission; sensitive asks first.
const actions = z.object({
  kind: z.literal("actions"),
  items: z
    .array(z.object({ function: z.string(), label: text, sensitive: z.boolean().default(false) }))
    .max(4),
});
const tabs = z.object({
  kind: z.literal("tabs"),
  items: z.array(z.object({ title: text, page: z.string().regex(/^\/[a-z0-9-/]*$/) })).max(2),
});

export const SLOTS = {
  "app.sidebar": badges,
  "app.actions": actions,
  "app.tabs": tabs,
  "server.badges": badges,
} as const;

export type SlotName = keyof typeof SLOTS;
export type SlotContent<S extends SlotName = SlotName> = z.input<(typeof SLOTS)[S]>;
export const isSlot = (n: string): n is SlotName => Object.hasOwn(SLOTS, n);
// What the page the slot sits on is about.
export interface SlotContext {
  slot: SlotName;
  teamId: string;
  appId?: string;
  serverId?: string;
  user: { id: string; name: string };
  locale: string;
}
