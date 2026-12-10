import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { DeploError } from "../v1/errors.js";
// Addresses an extension never reaches unless a person opted that one destination in.
const PRIVATE = new BlockList();
for (const [a, p] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["224.0.0.0", 3],
])
    PRIVATE.addSubnet(a, p, "ipv4");
for (const [a, p] of [
    ["::", 127],
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8],
    ["64:ff9b::", 96],
    ["2001:db8::", 32],
])
    PRIVATE.addSubnet(a, p, "ipv6");
const v4mapped = (ip) => /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
function inCidrs(ip, cidrs) {
    const list = new BlockList();
    for (const c of cidrs) {
        const [a, p] = c.split("/");
        list.addSubnet(a, Number(p), isIP(a) === 6 ? "ipv6" : "ipv4");
    }
    return list.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}
export async function assertSafeOutbound(raw, policy) {
    const no = (m) => {
        throw new DeploError("FORBIDDEN", m);
    };
    const url = URL.canParse(raw) ? new URL(raw) : no(`${raw} is not an address`);
    if (url.protocol !== "https:")
        no("only https addresses");
    if (url.username || url.password)
        no("an address with credentials in it");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const ips = isIP(host)
        ? [host]
        : await (policy.resolve ?? (async (h) => (await lookup(h, { all: true })).map((r) => r.address)))(host).catch(() => no(`${host} does not resolve`));
    if (!ips.length)
        no(`${host} does not resolve`);
    for (const raw of ips) {
        const ip = v4mapped(raw) ?? raw;
        const kind = isIP(ip) === 6 ? "ipv6" : "ipv4";
        if (inCidrs(ip, policy.denied))
            no(`${host} is inside Deplo's own network`);
        if (PRIVATE.check(ip, kind) && !policy.privateAllowed.includes(url.hostname))
            no(`${host} is a private address`);
    }
    return url;
}
const MAX_RESPONSE = 1 << 20;
// One request, no redirects followed, a capped body: what net.fetch does after the Giudice said yes.
// ponytail: DNS is checked then fetch resolves again; pin the address if rebinding matters here.
export async function outboundFetch(req, policy, f = fetch) {
    await assertSafeOutbound(req.url, policy);
    const timeout = Math.min(req.timeoutMs ?? 10_000, 10_000);
    const res = await f(req.url, {
        method: req.method ?? "GET",
        headers: req.headers,
        body: req.body,
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
    }).catch((e) => {
        throw new DeploError(e.name === "TimeoutError" ? "TIMEOUT" : "UNAVAILABLE", `${new URL(req.url).host}: ${e.message}`);
    });
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX_RESPONSE)
        throw new DeploError("UNAVAILABLE", "the answer is over 1 MB");
    return {
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: new TextDecoder().decode(buf),
    };
}
