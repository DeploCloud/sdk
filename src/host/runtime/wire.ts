// Shared memory between the host and a QuickJS thread: ctl[0..1] host→worker, ctl[2..4] worker→host.
export const CHUNK = 1 << 20;
const HEAD = 32;

export enum Up {
  Out = 1,
  Err = 2,
  Want = 3,
  Exit = 4,
}

export const wireBuffer = () => new SharedArrayBuffer(HEAD + 2 * CHUNK);

export function wire(sab: SharedArrayBuffer) {
  return {
    ctl: new Int32Array(sab, 0, 8),
    down: new Uint8Array(sab, HEAD, CHUNK),
    up: new Uint8Array(sab, HEAD + CHUNK, CHUNK),
  };
}
