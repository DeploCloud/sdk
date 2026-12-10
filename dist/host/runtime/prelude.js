(function() {

// \0@oxc-project+runtime@0.161.0/helpers/esm/typeof.js
	function _typeof(o) {
		"@babel/helpers - typeof";
		return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o) {
			return typeof o;
		} : function(o) {
			return o && "function" == typeof Symbol && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o;
		}, _typeof(o);
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/toPrimitive.js
	function toPrimitive(t, e) {
		if ("object" != _typeof(t) || !t) return t;
		var r;
		if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
			var i = r.call(t, e || "default");
			if ("object" != _typeof(i)) return i;
			throw new TypeError("@@toPrimitive must return a primitive value.");
		}
		return ("string" === e ? String : Number)(t);
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/toPropertyKey.js
	function toPropertyKey(t) {
		var i = toPrimitive(t, "string");
		return "symbol" == _typeof(i) ? i : i + "";
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/defineProperty.js
	function _defineProperty(e, r, t) {
		return (r = toPropertyKey(r)) in e ? Object.defineProperty(e, r, {
			value: t,
			enumerable: !0,
			configurable: !0,
			writable: !0
		}) : e[r] = t, e;
	}

// src/v1/errors.ts
	const ERROR_CODES = [
		"NOT_FOUND",
		"FORBIDDEN",
		"BAD_INPUT",
		"CONFLICT",
		"RATE_LIMITED",
		"SERVER_UNREACHABLE",
		"SERVER_OUTDATED",
		"UNAVAILABLE",
		"TIMEOUT",
		"INTERNAL"
	];
	var DeploError = class DeploError extends Error {
		constructor(code, message) {
			super(message);
			_defineProperty(this, "code", void 0);
			this.name = "DeploError";
			this.code = code;
		}
		static from(e) {
			if (e instanceof DeploError) return e;
			const o = typeof e === "object" && e || {};
			const code = o.code;
			const message = o.message;
			return new DeploError(ERROR_CODES.includes(code) ? code : "INTERNAL", typeof message === "string" ? message : String(e));
		}
	};

// src/host/runtime/dispatch.ts
	function conforms(spec, out, what) {
		if (!spec || out.status >= 400) return out;
		if (!(out.status in spec.responses)) throw new DeploError("INTERNAL", `${what} answered ${out.status}, not in its spec`);
		const r = spec.responses[out.status]?.safeParse(out.body);
		if (r && !r.success) throw new DeploError("INTERNAL", `${what} answered a body its spec does not describe: ${r.error.issues.map((i) => `${["body", ...i.path].join(".")}: ${i.message}`).join("; ")}`);
		return out;
	}
	async function dispatch(worker, call) {
		const handler = worker[call.kind]?.[call.name];
		if (typeof handler !== "function") throw new DeploError("INTERNAL", `the worker has no ${call.kind} handler "${call.name}"`);
		const out = await handler(call.ctx);
		const spec = (key) => worker.routes?.[key]?.spec;
		if (call.kind === "routes" && !("wait" in out)) return conforms(spec(call.name), out, call.name);
		if (call.kind === "continuations" && call.route) return conforms(spec(call.route), out, call.route);
		return out;
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/checkPrivateRedeclaration.js
	function _checkPrivateRedeclaration(e, t) {
		if (t.has(e)) throw new TypeError("Cannot initialize the same private elements twice on an object");
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/classPrivateFieldInitSpec.js
	function _classPrivateFieldInitSpec(e, t, a) {
		_checkPrivateRedeclaration(e, t), t.set(e, a);
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/assertClassBrand.js
	function _assertClassBrand(e, t, n) {
		if ("function" == typeof e ? e === t : e.has(t)) return arguments.length < 3 ? t : n;
		throw new TypeError("Private element is not present on this object");
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/classPrivateFieldGet2.js
	function _classPrivateFieldGet2(s, a) {
		return s.get(_assertClassBrand(s, a));
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/classPrivateFieldSet2.js
	function _classPrivateFieldSet2(s, a, r) {
		return s.set(_assertClassBrand(s, a), r), r;
	}

// \0@oxc-project+runtime@0.161.0/helpers/esm/classPrivateMethodInitSpec.js
	function _classPrivateMethodInitSpec(e, a) {
		_checkPrivateRedeclaration(e, a), a.add(e);
	}

// src/host/runtime/url.ts
	let _Symbol$iterator;
	const DEFAULT_PORT = {
		"http:": "80",
		"https:": "443",
		"ws:": "80",
		"wss:": "443",
		"ftp:": "21"
	};
	const special = (p) => p in DEFAULT_PORT || p === "file:";
	const fail = (s) => {
		throw new TypeError(`Invalid URL: ${s}`);
	};
	const encode = (s, keep) => s.replace(/%(?![0-9a-fA-F]{2})|[^%]/g, (c) => keep.test(c) ? c : encodeURIComponent(c));
	const PATH = /[A-Za-z0-9\-._~!$&'()*+,;=:@/]/;
	const QUERY = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?]/;
	const FRAGMENT = /[A-Za-z0-9\-._~!$&'()*+,;=:@/?#%]/;
	function dots(path) {
		const out = [];
		const parts = path.split("/");
		parts.forEach((seg, i) => {
			if (seg === "..") {
				if (out.length > 1) out.pop();
				if (i === parts.length - 1) out.push("");
			} else if (seg === ".") {
				if (i === parts.length - 1) out.push("");
			} else out.push(seg);
		});
		return out.join("/") || "/";
	}
	var _list = /* @__PURE__ */ new WeakMap();
	var _onChange = /* @__PURE__ */ new WeakMap();
	_Symbol$iterator = Symbol.iterator;
	var URLSearchParams = class {
		constructor(init = "", onChange) {
			_classPrivateFieldInitSpec(this, _list, []);
			_classPrivateFieldInitSpec(this, _onChange, void 0);
			if (typeof init === "string") for (const pair of init.replace(/^\?/, "").split("&")) {
				if (!pair) continue;
				const k = pair.indexOf("=");
				const d = (s) => decodeURIComponent(s.replace(/\+/g, " "));
				_classPrivateFieldGet2(_list, this).push(k < 0 ? [d(pair), ""] : [d(pair.slice(0, k)), d(pair.slice(k + 1))]);
			}
			else for (const [k, v] of Array.isArray(init) ? init : Object.entries(init)) _classPrivateFieldGet2(_list, this).push([String(k), String(v)]);
			_classPrivateFieldSet2(_onChange, this, onChange);
		}
		get size() {
			return _classPrivateFieldGet2(_list, this).length;
		}
		get(k) {
			return _classPrivateFieldGet2(_list, this).find(([n]) => n === k)?.[1] ?? null;
		}
		getAll(k) {
			return _classPrivateFieldGet2(_list, this).filter(([n]) => n === k).map(([, v]) => v);
		}
		has(k) {
			return _classPrivateFieldGet2(_list, this).some(([n]) => n === k);
		}
		append(k, v) {
			_classPrivateFieldGet2(_list, this).push([String(k), String(v)]);
			_classPrivateFieldGet2(_onChange, this)?.call(this);
		}
		set(k, v) {
			const at = _classPrivateFieldGet2(_list, this).findIndex(([n]) => n === k);
			_classPrivateFieldSet2(_list, this, _classPrivateFieldGet2(_list, this).filter(([n], i) => n !== k || i === at));
			if (at < 0) _classPrivateFieldGet2(_list, this).push([String(k), String(v)]);
			else _classPrivateFieldGet2(_list, this)[at] = [String(k), String(v)];
			_classPrivateFieldGet2(_onChange, this)?.call(this);
		}
		delete(k) {
			_classPrivateFieldSet2(_list, this, _classPrivateFieldGet2(_list, this).filter(([n]) => n !== k));
			_classPrivateFieldGet2(_onChange, this)?.call(this);
		}
		sort() {
			_classPrivateFieldGet2(_list, this).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
			_classPrivateFieldGet2(_onChange, this)?.call(this);
		}
		forEach(f) {
			for (const [k, v] of _classPrivateFieldGet2(_list, this)) f(v, k, this);
		}
		keys() {
			return _classPrivateFieldGet2(_list, this).map(([k]) => k)[Symbol.iterator]();
		}
		values() {
			return _classPrivateFieldGet2(_list, this).map(([, v]) => v)[Symbol.iterator]();
		}
		entries() {
			return _classPrivateFieldGet2(_list, this).map(([k, v]) => [k, v])[Symbol.iterator]();
		}
		[_Symbol$iterator]() {
			return this.entries();
		}
		toString() {
			const e = (s) => encodeURIComponent(s).replace(/%20/g, "+").replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
			return _classPrivateFieldGet2(_list, this).map(([k, v]) => `${e(k)}=${e(v)}`).join("&");
		}
	};
	var _search = /* @__PURE__ */ new WeakMap();
	var _hash = /* @__PURE__ */ new WeakMap();
	var _params = /* @__PURE__ */ new WeakMap();
	var _URL_brand = /* @__PURE__ */ new WeakSet();
	var URL = class URL {
		constructor(input, base) {
			_classPrivateMethodInitSpec(this, _URL_brand);
			_defineProperty(this, "protocol", "");
			_defineProperty(this, "username", "");
			_defineProperty(this, "password", "");
			_defineProperty(this, "hostname", "");
			_defineProperty(this, "port", "");
			_defineProperty(this, "pathname", "");
			_classPrivateFieldInitSpec(this, _search, "");
			_classPrivateFieldInitSpec(this, _hash, "");
			_classPrivateFieldInitSpec(this, _params, null);
			const s = String(input).trim();
			const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(.*)$/s.exec(s);
			if (m) _assertClassBrand(_URL_brand, this, _absolute).call(this, m[1].toLowerCase(), m[2], s);
			else if (base !== void 0) _assertClassBrand(_URL_brand, this, _relative).call(this, s, new URL(base));
			else fail(s);
		}
		get hash() {
			return _classPrivateFieldGet2(_hash, this) === "#" ? "" : _classPrivateFieldGet2(_hash, this);
		}
		set hash(v) {
			const f = String(v).replace(/^#/, "");
			_classPrivateFieldSet2(_hash, this, f ? `#${encode(f, FRAGMENT)}` : "");
		}
		get search() {
			return _classPrivateFieldGet2(_search, this);
		}
		set search(v) {
			const q = String(v).replace(/^\?/, "");
			_classPrivateFieldSet2(_search, this, q ? `?${encode(q, QUERY)}` : "");
			_classPrivateFieldSet2(_params, this, null);
		}
		get searchParams() {
			_classPrivateFieldGet2(_params, this) ?? _classPrivateFieldSet2(_params, this, new URLSearchParams(_classPrivateFieldGet2(_search, this), () => {
				const q = _classPrivateFieldGet2(_params, this).toString();
				_classPrivateFieldSet2(_search, this, q ? `?${q}` : "");
			}));
			return _classPrivateFieldGet2(_params, this);
		}
		get host() {
			return this.port ? `${this.hostname}:${this.port}` : this.hostname;
		}
		get origin() {
			return DEFAULT_PORT[this.protocol] ? `${this.protocol}//${this.host}` : "null";
		}
		get href() {
			const user = this.username ? `${this.username}${this.password ? `:${this.password}` : ""}@` : "";
			const auth = this.hostname || special(this.protocol) ? `//${user}${this.host}` : "";
			return `${this.protocol}${auth}${this.pathname}${_classPrivateFieldGet2(_search, this)}${_classPrivateFieldGet2(_hash, this)}`;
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
			} catch {
				return false;
			}
		}
	};
	function _absolute(protocol, rest, raw) {
		this.protocol = protocol;
		const tail = special(protocol) ? rest.replace(/\\/g, "/") : rest;
		const a = /^\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(tail);
		if (!a) {
			if (special(protocol)) fail(raw);
			const o = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(tail);
			this.pathname = encode(o[1], PATH);
			this.search = o[2] ?? "";
			this.hash = o[3] ?? "";
			return;
		}
		_assertClassBrand(_URL_brand, this, _authority).call(this, a[1], raw);
		const path = a[2];
		this.pathname = special(protocol) ? dots(encode(path || "/", PATH)) : encode(path, PATH);
		this.search = a[3] ?? "";
		this.hash = a[4] ?? "";
	}
	function _authority(auth, raw) {
		const at = auth.lastIndexOf("@");
		if (at >= 0) {
			const [u = "", p] = auth.slice(0, at).split(/:(.*)/s);
			this.username = encode(u, /[A-Za-z0-9\-._~!$&'()*+,;=]/);
			this.password = p ? encode(p, /[A-Za-z0-9\-._~!$&'()*+,;=]/) : "";
		}
		const hostport = auth.slice(at + 1);
		const h = /^(\[[0-9a-fA-F:.]+\]|[^:]*)(?::(\d*))?$/.exec(hostport) ?? fail(raw);
		const host = h[1].toLowerCase();
		if (special(this.protocol) && this.protocol !== "file:" && !host) fail(raw);
		if (/[\s<>^|%"`{}]/.test(host)) fail(raw);
		this.hostname = host;
		const port = h[2] ?? "";
		if (port && Number(port) > 65535) fail(raw);
		this.port = port === "" || DEFAULT_PORT[this.protocol] === String(Number(port)) ? "" : String(Number(port));
	}
	function _relative(s, b) {
		Object.assign(this, {
			protocol: b.protocol,
			username: b.username,
			password: b.password,
			hostname: b.hostname,
			port: b.port
		});
		const r = special(b.protocol) ? s.replace(/\\/g, "/") : s;
		if (r.startsWith("//")) return _assertClassBrand(_URL_brand, this, _absolute).call(this, b.protocol, r, s);
		const o = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(r);
		const path = o[1];
		this.pathname = !path ? b.pathname : dots(path.startsWith("/") ? encode(path, PATH) : b.pathname.replace(/[^/]*$/, "") + encode(path, PATH));
		this.search = o[2] !== void 0 ? o[2] : path ? "" : b.search;
		this.hash = o[3] ?? "";
	}

// src/host/runtime/bootstrap.ts
	function serve(worker) {
		const out = std.out;
		const send = (m) => {
			out.puts(`${JSON.stringify(m)}\n`);
			out.flush();
		};
		const log = (...a) => {
			std.err.puts(`${a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")}\n`);
			std.err.flush();
		};
		const g = globalThis;
		g.URL ?? (g.URL = URL);
		g.URLSearchParams ?? (g.URLSearchParams = URLSearchParams);
		g.console = {
			log,
			info: log,
			warn: log,
			error: log,
			debug: log
		};
		g.print = log;
		g.__deplo = { call(action, input) {
			send({
				t: "call",
				action,
				input
			});
			const r = JSON.parse(std.in.getline() ?? "{\"ok\":false,\"error\":{\"code\":\"INTERNAL\",\"message\":\"host gone\"}}");
			return r.ok ? Promise.resolve(r.value) : Promise.reject(r.error);
		} };
		const loop = async () => {
			for (let line = std.in.getline(); line !== null; line = std.in.getline()) {
				const call = JSON.parse(line);
				try {
					send({
						t: "done",
						ok: true,
						value: await dispatch(worker, call)
					});
				} catch (e) {
					if (e === null || e instanceof Error && e.name === "InternalError" && /out of memory/.test(e.message)) {
						std.err.puts("out of memory\n");
						std.err.flush();
						std.exit(1);
					}
					const x = e ?? {};
					send({
						t: "done",
						ok: false,
						error: {
							code: x.code ?? "INTERNAL",
							message: String(x.message ?? e)
						}
					});
				}
			}
		};
		loop();
	}

// \0deplo:prelude
	globalThis.__deploServe = serve;

})();