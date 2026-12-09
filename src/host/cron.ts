// Five-field cron in UTC: minute hour day-of-month month day-of-week; *, n, a-b, */s, a-b/s, lists.
const FIELDS: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

function field(src: string, [lo, hi]: [number, number]): Set<number> | null {
  if (src === "*") return null;
  const out = new Set<number>();
  for (const part of src.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`"${part}" is not a cron field`);
    const from = m[1] === "*" ? lo : Number(m[2]);
    const to = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : from;
    const step = m[4] ? Number(m[4]) : 1;
    if (from < lo || to > hi || from > to || step < 1) throw new Error(`"${part}" is out of range`);
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): (d: Date) => boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("a cron has five fields");
  const [min, hour, dom, mon, dow] = parts.map((p, i) => field(p, FIELDS[i] as [number, number]));
  if (dow?.has(7)) dow.add(0);
  return (d) => {
    const ok = (s: Set<number> | null | undefined, v: number) => !s || s.has(v);
    // Both day fields set: either one matches, as in every cron.
    const day =
      dom && dow
        ? dom.has(d.getUTCDate()) || dow.has(d.getUTCDay())
        : ok(dom, d.getUTCDate()) && ok(dow, d.getUTCDay());
    return (
      ok(min, d.getUTCMinutes()) && ok(hour, d.getUTCHours()) && ok(mon, d.getUTCMonth() + 1) && day
    );
  };
}

// The minutes in (after, upTo] a cron fires at; a tick that slept fires each one once.
export function dueMinutes(expr: string, after: Date, upTo: Date, max = 60): Date[] {
  const match = parseCron(expr);
  const out: Date[] = [];
  const t = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
  for (; t <= upTo && out.length < max; t.setTime(t.getTime() + 60_000))
    if (match(t)) out.push(new Date(t));
  return out;
}
