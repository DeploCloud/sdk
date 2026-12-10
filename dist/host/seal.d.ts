export interface Sealer {
    seal(plain: string): string;
    open(sealed: string): string;
}
export declare function sealer(secret: string, purpose?: string): Sealer;
