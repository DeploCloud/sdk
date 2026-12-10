import * as z from "zod";
export declare const SLOTS: {
    readonly "app.sidebar": z.ZodObject<{
        kind: z.ZodLiteral<"badges">;
        items: z.ZodArray<z.ZodObject<{
            label: z.ZodString;
            value: z.ZodOptional<z.ZodString>;
            tone: z.ZodEnum<{
                bad: "bad";
                good: "good";
                neutral: "neutral";
                warn: "warn";
            }>;
            hint: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    readonly "app.actions": z.ZodObject<{
        kind: z.ZodLiteral<"actions">;
        items: z.ZodArray<z.ZodObject<{
            function: z.ZodString;
            label: z.ZodString;
            sensitive: z.ZodDefault<z.ZodBoolean>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    readonly "app.tabs": z.ZodObject<{
        kind: z.ZodLiteral<"tabs">;
        items: z.ZodArray<z.ZodObject<{
            title: z.ZodString;
            page: z.ZodString;
        }, z.core.$strip>>;
    }, z.core.$strip>;
    readonly "server.badges": z.ZodObject<{
        kind: z.ZodLiteral<"badges">;
        items: z.ZodArray<z.ZodObject<{
            label: z.ZodString;
            value: z.ZodOptional<z.ZodString>;
            tone: z.ZodEnum<{
                bad: "bad";
                good: "good";
                neutral: "neutral";
                warn: "warn";
            }>;
            hint: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
};
export type SlotName = keyof typeof SLOTS;
export type SlotContent<S extends SlotName = SlotName> = z.input<(typeof SLOTS)[S]>;
export declare const isSlot: (n: string) => n is SlotName;
export interface SlotContext {
    slot: SlotName;
    teamId: string;
    appId?: string;
    serverId?: string;
    user: {
        id: string;
        name: string;
    };
    locale: string;
}
