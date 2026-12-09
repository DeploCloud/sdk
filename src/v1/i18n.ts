export type Params = Record<string, string | number>;

// The index of the "}" closing the "{" at start, counting nested braces.
function closing(s: string, start: number): number {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

// QuickJS has no Intl: there the plural falls back to English rules.
function category(n: number, locale: string): string {
  try {
    return new Intl.PluralRules(locale).select(n);
  } catch {
    return n === 1 ? "one" : "other";
  }
}

function plural(spec: string, n: number, params: Params, locale: string): string {
  const branches = new Map<string, string>();
  let i = 0;
  while (i < spec.length) {
    const open = spec.indexOf("{", i);
    if (open === -1) break;
    const end = closing(spec, open);
    if (end === -1) break;
    branches.set(spec.slice(i, open).trim(), spec.slice(open + 1, end));
    i = end + 1;
  }
  const text = branches.get(`=${n}`) ?? branches.get(category(n, locale)) ?? branches.get("other");
  return text === undefined ? "" : format(text.replaceAll("#", String(n)), params, locale);
}

// {name} and {count, plural, =0 {...} one {...} other {...}}, the subset of ICU the panel uses.
export function format(message: string, params: Params = {}, locale = "en"): string {
  let out = "";
  let i = 0;
  while (i < message.length) {
    const open = message.indexOf("{", i);
    const end = open === -1 ? -1 : closing(message, open);
    if (end === -1) return out + message.slice(i);
    out += message.slice(i, open);
    const body = message.slice(open + 1, end);
    const m = /^\s*(\w+)\s*(?:,\s*plural\s*,([\s\S]*))?$/.exec(body);
    const value = m ? params[m[1] as string] : undefined;
    if (!m || value === undefined) out += `{${body}}`;
    else out += m[2] === undefined ? String(value) : plural(m[2], Number(value), params, locale);
    i = end + 1;
  }
  return out;
}

export type Translate = (key: string, params?: Params) => string;

// A missing key shows the key itself, so a gap is visible instead of silent.
export const translator =
  (messages: Record<string, string>, locale: string): Translate =>
  (key, params) =>
    format(messages[key] ?? key, params, locale);
