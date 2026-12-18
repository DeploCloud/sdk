// MAJOR.MINOR.PATCH[-prerelease], no build metadata.
export const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;

/** Semver precedence of two valid versions: negative, zero or positive. */
export function compareSemver(a: string, b: string): number {
  const [ma, ...pa] = split(a);
  const [mb, ...pb] = split(b);
  for (let i = 0; i < 3; i++) {
    const d = Number(ma?.[i]) - Number(mb?.[i]);
    if (d) return d;
  }
  // A release ranks above any of its prereleases.
  if (!pa.length || !pb.length) return pb.length - pa.length;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function split(v: string): [string[], ...string[]] {
  const m = SEMVER.exec(v);
  if (!m) throw new TypeError(`"${v}" is not a MAJOR.MINOR.PATCH[-prerelease] version`);
  return [[m[1], m[2], m[3]] as string[], ...(m[4]?.split(".") ?? [])];
}
