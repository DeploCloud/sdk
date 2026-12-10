import * as z from "zod";
export declare const COLUMN_TYPES: readonly ["text", "integer", "boolean", "timestamp", "secret"];
export type ColumnType = (typeof COLUMN_TYPES)[number];
export declare const dbSchema: z.ZodObject<{
    tables: z.ZodRecord<z.ZodString, z.ZodObject<{
        columns: z.ZodRecord<z.ZodString, z.ZodObject<{
            type: z.ZodEnum<{
                boolean: "boolean";
                integer: "integer";
                secret: "secret";
                text: "text";
                timestamp: "timestamp";
            }>;
            nullable: z.ZodOptional<z.ZodBoolean>;
            primaryKey: z.ZodOptional<z.ZodBoolean>;
            default: z.ZodOptional<z.ZodUnion<readonly [z.ZodString, z.ZodNumber, z.ZodBoolean]>>;
        }, z.core.$strict>>;
        indexes: z.ZodOptional<z.ZodArray<z.ZodObject<{
            columns: z.ZodArray<z.ZodString>;
            unique: z.ZodOptional<z.ZodBoolean>;
        }, z.core.$strict>>>;
    }, z.core.$strict>>;
}, z.core.$strict>;
export type DbSchema = z.output<typeof dbSchema>;
export declare function parseDbSchema(json: unknown): DbSchema;
export declare const primaryKey: (db: DbSchema, tableName: string) => string | undefined;
export declare function diffDbSchema(from: DbSchema, to: DbSchema): string[];
