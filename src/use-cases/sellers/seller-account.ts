import { Prisma, type PrismaClient } from "@prisma/client";
import { partnerSecret, partnerTokenDigest } from "../../functions/partner-credential";
import { SELLER_SESSION_TTL_MS } from "./seller-auth";

export class SellerMarketError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
    }
}

export function sellerFeatures() {
    return { account: true, discovery: true };
}

export function sellerAccountCapabilities(_accountId: string) {
    return sellerFeatures();
}

export type SellerIdentity = { sub: string; email: string; name?: string; authoritativeEmail: boolean };
export type VerifySellerIdentity = (credential: string) => Promise<SellerIdentity | null>;
type GoogleTokenClient = {
    verifyIdToken(input: { idToken: string; audience: string }): Promise<{ getPayload(): {
        email_verified?: boolean; sub?: string; email?: string; name?: string; hd?: string;
    } | undefined }>;
};
let verifier: GoogleTokenClient | undefined;

export const verifySellerIdentity: VerifySellerIdentity = async (credential) => {
    const audience = process.env.GOOGLE_CLIENT_ID;
    if (!audience) return null;
    try {
        if (!verifier) {
            const { google } = require("googleapis") as { google: { auth: { OAuth2: new () => GoogleTokenClient } } };
            verifier = new google.auth.OAuth2();
        }
        const ticket = await verifier.verifyIdToken({ idToken: credential, audience });
        const claims = ticket.getPayload();
        if (!claims?.email_verified || !claims.sub || !claims.email) return null;
        const email = claims.email.trim().toLowerCase();
        return { sub: claims.sub, email, name: claims.name, authoritativeEmail: email.endsWith("@gmail.com") || Boolean(claims.hd) };
    } catch {
        return null;
    }
};

export const sellerAccountDenied = () => new SellerMarketError(401, "SELLER_SESSION_REQUIRED", "Não foi possível entrar com esta conta.");
export const sellerResourceMissing = () => new SellerMarketError(404, "NOT_FOUND", "Registro indisponível.");

export type LegacySellerCandidate = { id: string; venueId: string; sellerGoogleId: string | null; sellerAccountId: string | null; sellerEmail: string | null };

export function legacySellerClaims(rows: LegacySellerCandidate[], accountId: string, identity: SellerIdentity) {
    const buckets = new Map<string, LegacySellerCandidate[]>();
    for (const row of rows) {
        const bucket = buckets.get(row.venueId) ?? [];
        bucket.push(row);
        buckets.set(row.venueId, bucket);
    }
    return [...buckets.values()].flatMap((bucket) => {
        if (bucket.some((row) => row.sellerAccountId === accountId)) return [];
        const fixed = bucket.find((row) => row.sellerGoogleId === identity.sub);
        if (fixed) return fixed.sellerAccountId === null ? [fixed] : [];
        if (!identity.authoritativeEmail || bucket.length !== 1) return [];
        const [row] = bucket;
        return row.sellerAccountId === null && row.sellerGoogleId === null && row.sellerEmail?.trim().toLowerCase() === identity.email ? [row] : [];
    });
}

export async function ensureSellerIdentity(db: Pick<Prisma.TransactionClient, "sellerAccount">, identity: SellerIdentity) {
    const googleSubject = Buffer.from(identity.sub, "utf8");
    if (!googleSubject.length || googleSubject.length > 255 || !identity.email || identity.email.length > 254) throw sellerAccountDenied();
    const displayName = identity.name?.trim().slice(0, 120) || null;
    try {
        return await db.sellerAccount.upsert({
            where: { googleSubject },
            create: { googleSubject, email: identity.email, displayName },
            update: { email: identity.email },
        });
    } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
        return db.sellerAccount.update({ where: { googleSubject }, data: { email: identity.email } });
    }
}

export async function loginSellerAccount(db: PrismaClient, identity: SellerIdentity, now = new Date()) {
    const account = await ensureSellerIdentity(db, identity);
    if (account.suspendedAt) throw sellerAccountDenied();

    const candidates = await db.partnership.findMany({
        where: { sellerManaged: true, OR: [
            { sellerGoogleId: identity.sub },
            { sellerAccountId: account.id },
            ...(identity.authoritativeEmail ? [{ sellerEmail: identity.email }] : []),
        ] },
        select: { id: true, venueId: true, sellerGoogleId: true, sellerAccountId: true, sellerEmail: true },
    });
    for (const row of legacySellerClaims(candidates, account.id, identity)) {
        try {
            await claimLegacySeller(db, row, account.id, identity.sub);
        } catch (error) {
            if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
        }
    }

    const session = partnerSecret();
    const expiresAt = new Date(now.getTime() + SELLER_SESSION_TTL_MS);
    await db.sellerAccountSession.create({ data: { sellerAccountId: account.id, digest: partnerTokenDigest(session), expiresAt } });
    return { session, expiresAt, account: { id: account.id, displayName: account.displayName }, capabilities: sellerAccountCapabilities(account.id) };
}

export async function claimLegacySeller(db: PrismaClient, row: LegacySellerCandidate, accountId: string, googleSub: string) {
    return db.$transaction(async (tx) => {
        const result = await tx.partnership.updateMany({
            where: { id: row.id, sellerManaged: true, sellerAccountId: null, sellerGoogleId: row.sellerGoogleId, sellerEmail: row.sellerEmail },
            data: { sellerAccountId: accountId, sellerGoogleId: googleSub },
        });
        if (result.count) await tx.partnerAudit.create({ data: {
            venueId: row.venueId, partnershipId: row.id, systemOrigin: true, action: "LINK_SELLER_ACCOUNT",
        } });
        return result.count > 0;
    });
}

export async function sellerAccountForSession(db: PrismaClient, session: string, now = new Date()) {
    if (!session || session.length > 128) throw sellerAccountDenied();
    const row = await db.sellerAccountSession.findUnique({
        where: { digest: partnerTokenDigest(session) },
        include: { account: { select: { id: true, displayName: true, suspendedAt: true } } },
    });
    if (!row || row.revokedAt || row.expiresAt <= now || row.account.suspendedAt) throw sellerAccountDenied();
    return row.account;
}

export const activeSellerPartnership = { sellerManaged: true, enabled: true, revokedAt: null } as const;

export async function accountPartnership(db: PrismaClient, sellerAccountId: string, venueId: string) {
    const row = await db.partnership.findFirst({
        where: { sellerAccountId, venueId, ...activeSellerPartnership },
        select: { id: true, publicCode: true, venue: { select: { id: true, name: true, logoUrl: true } } },
    });
    if (!row) throw sellerResourceMissing();
    return row;
}
