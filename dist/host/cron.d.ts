export declare function parseCron(expr: string): (d: Date) => boolean;
export declare function dueMinutes(expr: string, after: Date, upTo: Date, max?: number): Date[];
