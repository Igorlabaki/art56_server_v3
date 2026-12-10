export function partnerAccessEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.PARTNER_ACCESS_ENABLED === "true";
}

export function partnerWritesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return partnerAccessEnabled(env) && env.PARTNER_WRITES_ENABLED === "true";
}

export function sellerAccessEnabled(_venueId: string, _env: NodeJS.ProcessEnv = process.env): boolean {
    return true;
}
