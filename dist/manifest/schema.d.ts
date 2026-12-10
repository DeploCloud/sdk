import * as z from "zod";
export declare const SLUG: RegExp;
export declare const HTTP_METHODS: readonly ["GET", "POST", "PUT", "PATCH", "DELETE"];
export declare const manifestSchema: z.ZodObject<{
    schemaVersion: z.ZodLiteral<1>;
    slug: z.ZodString;
    name: z.ZodString;
    description: z.ZodString;
    version: z.ZodString;
    author: z.ZodObject<{
        name: z.ZodString;
        url: z.ZodOptional<z.ZodURL>;
    }, z.core.$strict>;
    license: z.ZodString;
    compat: z.ZodObject<{
        apiVersion: z.ZodLiteral<"v1">;
        deploMin: z.ZodString;
        deploMax: z.ZodNullable<z.ZodString>;
    }, z.core.$strict>;
    permissions: z.ZodArray<z.ZodString>;
    user_permissions: z.ZodOptional<z.ZodArray<z.ZodObject<{
        name: z.ZodString;
        label: z.ZodString;
        reach: z.ZodEnum<{
            instance: "instance";
            resource: "resource";
            team: "team";
        }>;
        defaults: z.ZodObject<{
            owner: z.ZodBoolean;
            member: z.ZodBoolean;
            viewer: z.ZodBoolean;
        }, z.core.$strict>;
    }, z.core.$strict>>>;
    actions: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    settings: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodObject<{
        type: z.ZodEnum<{
            secret: "secret";
            string: "string";
            url: "url";
        }>;
        label: z.ZodString;
        required: z.ZodOptional<z.ZodBoolean>;
    }, z.core.$strict>>>;
    schedules: z.ZodOptional<z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        cron: z.ZodString;
    }, z.core.$strict>>>;
    profile: z.ZodOptional<z.ZodEnum<{
        hosting: "hosting";
    }>>;
    routes: z.ZodOptional<z.ZodArray<z.ZodObject<{
        method: z.ZodEnum<{
            DELETE: "DELETE";
            GET: "GET";
            PATCH: "PATCH";
            POST: "POST";
            PUT: "PUT";
        }>;
        path: z.ZodString;
        auth: z.ZodOptional<z.ZodObject<{
            bearer: z.ZodString;
        }, z.core.$strict>>;
    }, z.core.$strict>>>;
    ui: z.ZodOptional<z.ZodObject<{
        entry: z.ZodString;
        styles: z.ZodOptional<z.ZodString>;
        icon: z.ZodOptional<z.ZodString>;
        area: z.ZodDefault<z.ZodEnum<{
            instance: "instance";
            team: "team";
        }>>;
        home: z.ZodOptional<z.ZodString>;
        pages: z.ZodArray<z.ZodObject<{
            path: z.ZodString;
            title: z.ZodString;
            icon: z.ZodOptional<z.ZodString>;
            permission: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>>;
    }, z.core.$strict>>;
    worker: z.ZodOptional<z.ZodObject<{
        entry: z.ZodString;
        runtime: z.ZodLiteral<"quickjs">;
        timeoutMs: z.ZodDefault<z.ZodNumber>;
        memoryLimitMb: z.ZodDefault<z.ZodNumber>;
    }, z.core.$strict>>;
    storage: z.ZodOptional<z.ZodObject<{
        quotaMb: z.ZodNumber;
    }, z.core.$strict>>;
}, z.core.$strict>;
export type Manifest = z.output<typeof manifestSchema>;
export type ManifestInput = z.input<typeof manifestSchema>;
export declare function parseManifest(json: unknown): Manifest;
export declare const schemaName: (slug: string) => string;
