// Shared memory between the host and a QuickJS thread: ctl[0..1] host→worker, ctl[2..4] worker→host.
export const CHUNK = 1 << 20;
const HEAD = 32;
export var Up;
(function (Up) {
    Up[Up["Out"] = 1] = "Out";
    Up[Up["Err"] = 2] = "Err";
    Up[Up["Want"] = 3] = "Want";
    Up[Up["Exit"] = 4] = "Exit";
})(Up || (Up = {}));
export const wireBuffer = () => new SharedArrayBuffer(HEAD + 2 * CHUNK);
export function wire(sab) {
    return {
        ctl: new Int32Array(sab, 0, 8),
        down: new Uint8Array(sab, HEAD, CHUNK),
        up: new Uint8Array(sab, HEAD + CHUNK, CHUNK),
    };
}
