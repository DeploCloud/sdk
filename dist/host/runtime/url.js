// URL and URLSearchParams for the QuickJS worker, which has neither: absolute and relative
// addresses, the parts a worker reads. ponytail: no IDNA or IPv4 shorthand; whatwg-url if one needs them.
const DEFAULT_PORT = {
    "http:": "80",
    "https:": "443",
    "ws:": "80",
    "wss:": "443",
    "ftp:": "21",
};
const special = (p) => p in DEFAULT_PORT || p === "file:";
const fail = (s) => {
    throw new TypeError(`Invalid URL: ${s}`);
};
// Keeps what is already %-encoded, encodes the rest the way a browser does for that part.
const encode = (s, keep) => s.replace(/%(?![0-9a-fA-F]{2})|[^%]/g, (c) => (keep.test(c) ? c : encodeURIComponent(c)));
const PATH = /[A-Za-z0-9\-._~!$&'()*+,;=:@/]/;
const QUERY = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?]/;
const FRAGMENT = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?#%]/;
function dots(path) {
    const out = [];
    const parts = path.split("/");
    parts.forEach((seg, i) => {
        if (seg === "..") {
            if (out.length > 1)
                out.pop();
            if (i === parts.length - 1)
                out.push("");
        }
        else if (seg === ".") {
            if (i === parts.length - 1)
                out.push("");
        }
        else
            out.push(seg);
    });
    return out.join("/") || "/";
}
export class URLSearchParams {
    #list = [];
    #onChange;
    constructor(init = "", onChange) {
        if (typeof init === "string") {
            for (const pair of init.replace(/^\?/, "").split("&")) {
                if (!pair)
                    continue;
                const k = pair.indexOf("=");
                const d = (s) => decodeURIComponent(s.replace(/\+/g, " "));
                this.#list.push(k < 0 ? [d(pair), ""] : [d(pair.slice(0, k)), d(pair.slice(k + 1))]);
            }
        }
        else
            for (const [k, v] of Array.isArray(init) ? init : Object.entries(init))
                this.#list.push([String(k), String(v)]);
        this.#onChange = onChange;
    }
    get size() {
        return this.#list.length;
    }
    get(k) {
        return this.#list.find(([n]) => n === k)?.[1] ?? null;
    }
    getAll(k) {
        return this.#list.filter(([n]) => n === k).map(([, v]) => v);
    }
    has(k) {
        return this.#list.some(([n]) => n === k);
    }
    append(k, v) {
        this.#list.push([String(k), String(v)]);
        this.#onChange?.();
    }
    set(k, v) {
        const at = this.#list.findIndex(([n]) => n === k);
        this.#list = this.#list.filter(([n], i) => n !== k || i === at);
        if (at < 0)
            this.#list.push([String(k), String(v)]);
        else
            this.#list[at] = [String(k), String(v)];
        this.#onChange?.();
    }
    delete(k) {
        this.#list = this.#list.filter(([n]) => n !== k);
        this.#onChange?.();
    }
    sort() {
        this.#list.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        this.#onChange?.();
    }
    forEach(f) {
        for (const [k, v] of this.#list)
            f(v, k, this);
    }
    keys() {
        return this.#list.map(([k]) => k)[Symbol.iterator]();
    }
    values() {
        return this.#list.map(([, v]) => v)[Symbol.iterator]();
    }
    entries() {
        return this.#list.map(([k, v]) => [k, v])[Symbol.iterator]();
    }
    [Symbol.iterator]() {
        return this.entries();
    }
    toString() {
        const e = (s) => encodeURIComponent(s)
            .replace(/%20/g, "+")
            .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
        return this.#list.map(([k, v]) => `${e(k)}=${e(v)}`).join("&");
    }
}
export class URL {
    protocol = "";
    username = "";
    password = "";
    hostname = "";
    port = "";
    pathname = "";
    #search = "";
    #hash = "";
    #params = null;
    constructor(input, base) {
        const s = String(input).trim();
        const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(.*)$/s.exec(s);
        if (m)
            this.#absolute(m[1].toLowerCase(), m[2], s);
        else if (base !== undefined)
            this.#relative(s, new URL(base));
        else
            fail(s);
    }
    #absolute(protocol, rest, raw) {
        this.protocol = protocol;
        const tail = special(protocol) ? rest.replace(/\\/g, "/") : rest;
        const a = /^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(tail);
        if (!a) {
            if (special(protocol))
                fail(raw);
            const o = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(tail);
            this.pathname = encode(o[1], PATH);
            this.search = o[2] ?? "";
            this.hash = o[3] ?? "";
            return;
        }
        this.#authority(a[1], raw);
        const path = a[2];
        this.pathname = special(protocol) ? dots(encode(path || "/", PATH)) : encode(path, PATH);
        this.search = a[3] ?? "";
        this.hash = a[4] ?? "";
    }
    #authority(auth, raw) {
        const at = auth.lastIndexOf("@");
        if (at >= 0) {
            const [u = "", p] = auth.slice(0, at).split(/:(.*)/s);
            this.username = encode(u, /[A-Za-z0-9\-._~!$&'()*+,;=]/);
            this.password = p ? encode(p, /[A-Za-z0-9\-._~!$&'()*+,;=]/) : "";
        }
        const hostport = auth.slice(at + 1);
        const h = /^(\[[0-9a-fA-F:.]+\]|[^:]*)(?::(\d*))?$/.exec(hostport) ?? fail(raw);
        const host = h[1].toLowerCase();
        if (special(this.protocol) && this.protocol !== "file:" && !host)
            fail(raw);
        if (/[\s<>^|%"`{}]/.test(host))
            fail(raw);
        this.hostname = host;
        const port = h[2] ?? "";
        if (port && Number(port) > 65535)
            fail(raw);
        this.port =
            port === "" || DEFAULT_PORT[this.protocol] === String(Number(port))
                ? ""
                : String(Number(port));
    }
    #relative(s, b) {
        Object.assign(this, {
            protocol: b.protocol,
            username: b.username,
            password: b.password,
            hostname: b.hostname,
            port: b.port,
        });
        const r = special(b.protocol) ? s.replace(/\\/g, "/") : s;
        if (r.startsWith("//"))
            return this.#absolute(b.protocol, r, s);
        const o = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(r);
        const path = o[1];
        this.pathname = !path
            ? b.pathname
            : dots(path.startsWith("/")
                ? encode(path, PATH)
                : b.pathname.replace(/[^/]*$/, "") + encode(path, PATH));
        this.search = o[2] !== undefined ? o[2] : path ? "" : b.search;
        this.hash = o[3] ?? "";
    }
    get hash() {
        return this.#hash === "#" ? "" : this.#hash;
    }
    set hash(v) {
        const f = String(v).replace(/^#/, "");
        this.#hash = f ? `#${encode(f, FRAGMENT)}` : "";
    }
    get search() {
        return this.#search;
    }
    set search(v) {
        const q = String(v).replace(/^\?/, "");
        this.#search = q ? `?${encode(q, QUERY)}` : "";
        this.#params = null;
    }
    get searchParams() {
        this.#params ??= new URLSearchParams(this.#search, () => {
            const q = this.#params.toString();
            this.#search = q ? `?${q}` : "";
        });
        return this.#params;
    }
    get host() {
        return this.port ? `${this.hostname}:${this.port}` : this.hostname;
    }
    get origin() {
        return DEFAULT_PORT[this.protocol] ? `${this.protocol}//${this.host}` : "null";
    }
    get href() {
        const user = this.username
            ? `${this.username}${this.password ? `:${this.password}` : ""}@`
            : "";
        const auth = this.hostname || special(this.protocol) ? `//${user}${this.host}` : "";
        return `${this.protocol}${auth}${this.pathname}${this.#search}${this.#hash}`;
    }
    toString() {
        return this.href;
    }
    toJSON() {
        return this.href;
    }
    static canParse(input, base) {
        try {
            new URL(input, base);
            return true;
        }
        catch {
            return false;
        }
    }
}
