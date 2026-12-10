export declare const CHUNK: number;
export declare enum Up {
    Out = 1,
    Err = 2,
    Want = 3,
    Exit = 4
}
export declare const wireBuffer: () => SharedArrayBuffer;
export declare function wire(sab: SharedArrayBuffer): {
    ctl: Int32Array<SharedArrayBuffer>;
    down: Uint8Array<SharedArrayBuffer>;
    up: Uint8Array<SharedArrayBuffer>;
};
