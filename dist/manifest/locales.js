// The panel's six languages; English is the manifest itself plus locales/en.json for messages.
export const LOCALES = ["en", "it", "es", "de", "fr", "pt-BR"];
// The manifest text a translation may replace; Deplo's own permissions are never translated here.
export function manifestKeys(m) {
    return new Set([
        "name",
        "description",
        ...(m.user_permissions ?? []).map((u) => `permissions.${u.name}`),
        ...(m.ui?.pages ?? []).map((p) => `pages.${p.path}.title`),
        ...Object.keys(m.settings ?? {}).map((k) => `settings.${k}.label`),
    ]);
}
export const placeholders = (s) => new Set([...s.matchAll(/\{\s*(\w+)\s*[,}]/g)].map((x) => x[1]));
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
// Returns every problem; files maps "locales/<lang>.json" to its parsed JSON.
export function localeProblems(m, files) {
    const problems = [];
    const allowed = manifestKeys(m);
    const en = files.get("locales/en.json");
    const source = isRecord(en) && isRecord(en.messages) ? en.messages : {};
    for (const [file, json] of files) {
        const lang = /^locales\/(.+)\.json$/.exec(file)?.[1];
        if (!lang || !LOCALES.includes(lang)) {
            problems.push(`${file}: not one of ${LOCALES.join(", ")}`);
            continue;
        }
        if (!isRecord(json)) {
            problems.push(`${file}: must be an object`);
            continue;
        }
        for (const [key, value] of Object.entries(json)) {
            if (key === "messages")
                continue;
            if (lang === "en")
                problems.push(`${file}: "${key}" is the manifest's own English`);
            else if (!allowed.has(key))
                problems.push(`${file}: "${key}" is not in the manifest`);
            else if (typeof value !== "string")
                problems.push(`${file}: "${key}" must be a string`);
        }
        if (json.messages === undefined)
            continue;
        if (!isRecord(json.messages)) {
            problems.push(`${file}: messages must be an object`);
            continue;
        }
        for (const [key, value] of Object.entries(json.messages)) {
            const english = source[key];
            if (typeof value !== "string")
                problems.push(`${file}: messages.${key} must be a string`);
            else if (typeof english !== "string")
                problems.push(`${file}: messages.${key} is not in locales/en.json`);
            else
                for (const p of placeholders(value))
                    if (!placeholders(english).has(p))
                        problems.push(`${file}: messages.${key} uses {${p}}, which English does not`);
        }
    }
    return problems;
}
