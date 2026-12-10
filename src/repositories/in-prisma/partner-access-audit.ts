const DROPPED = new Set(["secret", "secrethash", "token", "authorization", "cookie", "password"]);

export function minimizeAudit(value: Record<string, string | number | boolean | null>): Record<string, string | number | boolean | null> {
    const out: Record<string, string | number | boolean | null> = {};
    for (const [key, item] of Object.entries(value)) {
        if (DROPPED.has(key.toLowerCase())) continue;
        out[key] = item;
    }
    return out;
}
