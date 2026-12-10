import { parsePermission } from "../v1/catalog.js";
import { EVENTS, isEvent } from "../v1/events.js";
import { ACTION_META } from "../v1/meta.js";
function sayOf(raw) {
    const meta = ACTION_META[raw];
    if (meta)
        return { says: meta.says, sensitive: meta.sensitive };
    const p = parsePermission(raw);
    const plain = {
        "storage.read": "Keeps its own data in Deplo",
        "storage.write": "Keeps its own data in Deplo",
        cron: "Runs on a schedule, with nobody behind it",
        "ui.toast": "Shows short notices in Deplo",
        "http.inbound": "Answers requests from outside Deplo",
    };
    switch (p?.name) {
        case "net.fetch":
            return { says: `Sends data to ${p.arg}`, sensitive: false };
        case "net.fetch.configurable":
            return { says: "Sends data to an address you set", sensitive: false };
        case "net.fetch.approved":
            return { says: "Sends data to addresses you approve one by one", sensitive: false };
        case "events.subscribe": {
            const sensitive = isEvent(p.arg) && EVENTS[p.arg].sensitive;
            return {
                says: sensitive ? "Hears about security events" : "Hears about what happens in Deplo",
                sensitive,
            };
        }
        case "ui.slot":
            return { says: "Adds to Deplo's own pages", sensitive: false };
    }
    return { says: plain[raw] ?? raw, sensitive: false };
}
export function describeGrants(m) {
    const by = new Map();
    for (const raw of m.permissions) {
        const { says, sensitive } = sayOf(raw);
        const g = by.get(says) ?? { says, details: [], sensitive: false };
        g.details.push(raw);
        g.sensitive ||= sensitive;
        by.set(says, g);
    }
    return [...by.values()].sort((a, b) => Number(b.sensitive) - Number(a.sensitive));
}
// What an update asks for on top: it waits for a person's yes when this is not empty.
export function addedPermissions(from, to) {
    const had = new Set(from.permissions);
    return to.permissions.filter((p) => !had.has(p));
}
