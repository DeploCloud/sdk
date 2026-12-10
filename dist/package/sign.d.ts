export interface SigningKey {
    publicKey: string;
    privateKey: string;
}
export declare function generateSigningKey(): SigningKey;
export declare function signDepx(zip: Uint8Array, privateKeyPem: string): Uint8Array;
export declare function signedBy(files: Map<string, Uint8Array>, trusted: readonly string[]): string | null;
