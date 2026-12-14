const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

export type GoogleAccount = {
    sub: string;
    email: string;
    emailVerified: boolean;
};

export type GoogleTokenVerifier = (credential: string, audience: string) => Promise<GoogleAccount | null>;

export async function verifyGoogleIdToken(
    credential: string,
    audience: string,
    fetchImpl: typeof fetch = fetch,
    now: Date = new Date(),
): Promise<GoogleAccount | null> {
    const token = credential.trim();
    if (!token || !audience.trim()) return null;
    let response: Response;
    try {
        response = await fetchImpl("https://oauth2.googleapis.com/tokeninfo", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ id_token: token }),
        });
    } catch {
        return null;
    }
    if (!response.ok) return null;
    const body = await response.json() as { iss?: unknown; aud?: unknown; sub?: unknown; email?: unknown; email_verified?: unknown; exp?: unknown };
    const iss = typeof body.iss === "string" ? body.iss : "";
    const aud = typeof body.aud === "string" ? body.aud : "";
    const sub = typeof body.sub === "string" ? body.sub : "";
    const email = typeof body.email === "string" ? body.email : "";
    const emailVerified = body.email_verified === true || body.email_verified === "true";
    const exp = typeof body.exp === "string" || typeof body.exp === "number" ? Number(body.exp) : NaN;
    if (!GOOGLE_ISSUERS.has(iss) || aud !== audience || !sub || !email || !emailVerified) return null;
    if (!Number.isFinite(exp) || exp * 1000 <= now.getTime()) return null;
    return { sub, email, emailVerified };
}
