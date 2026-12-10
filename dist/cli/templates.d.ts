export interface InitOptions {
    slug: string;
    ui: boolean;
    worker: boolean;
}
export declare function projectFiles(o: InitOptions): Record<string, string>;
