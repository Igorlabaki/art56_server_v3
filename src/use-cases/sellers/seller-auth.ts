import { createOriginLimiter, OriginLimiter } from "../../functions/public-surface-limit";
import { partnerSecret, partnerTokenDigest } from "../../functions/partner-credential";
import { PortalOrder, PortalProjection } from "../partners/portal";
import { GoogleAccount, GoogleTokenVerifier } from "./google-id-token";
import { SellerReport, sellerReport } from "./seller-report";
import type { SellerReportScope, SellerTabQuery, SellerTabReport } from "./seller-report-tabs";

export const SELLER_LOGIN_DENIED = "Não foi possível entrar com esta conta.";
export const SELLER_SESSION_TTL_MS = 10 * 24 * 60 * 60 * 1000;
export const SELLER_SELECTION_TTL_MS = 15 * 60 * 1000;

export const sellerLoginLimiter = createOriginLimiter(8, 60_000);

export class SellerAuthError extends Error {
    readonly retryAfter: number | null;

    constructor(
        readonly status: number,
        message: string,
        retryAfter: number | null = null,
    ) {
        super(message);
        this.name = "SellerAuthError";
        this.retryAfter = retryAfter;
    }
}

export type SellerVenue = { venueId: string; venueName: string };

export type SellerCandidate = SellerVenue & {
    partnershipId: string;
    sellerGoogleId: string | null;
};

export type SellerSessionKind = "PANEL" | "SELECTION";

export type SellerSessionRow = {
    kind: SellerSessionKind;
    venueId: string | null;
    partnershipId: string | null;
    expiresAt: string;
    revokedAt: string | null;
    allowedIds: string | null;
    googleSub: string | null;
};

export type SellerLoginResult =
    | { session: string; expiresAt: string; venue: SellerVenue }
    | { venues: SellerVenue[]; selection: string };

export interface SellerAuthStore {
    listCandidates(sub: string, email: string): Promise<SellerCandidate[]>;
    bindGoogleId(partnershipId: string, sub: string): Promise<"bound" | "same" | "other">;
    insertSession(input: {
        kind: SellerSessionKind;
        venueId: string | null;
        partnershipId: string | null;
        digest: Buffer;
        expiresAt: string;
        allowedIds: string | null;
        googleSub: string | null;
    }): Promise<void>;
    findSession(digest: Buffer): Promise<SellerSessionRow | null>;
    revokeSession(digest: Buffer, at: string): Promise<void>;
    stillActive(partnershipId: string, googleSub: string): Promise<SellerVenue | null>;
    projection(partnershipId: string, limit?: number, cursor?: string): Promise<PortalProjection | null>;
    ordersFor(partnershipId: string): Promise<PortalOrder[] | null>;
    reportTab?(scope: SellerReportScope, query: SellerTabQuery): Promise<SellerTabReport | null>;
}

export type SellerLoginLog = { result: "ok" | "denied" | "rate_limited"; venueCount: number };

function denied(): SellerAuthError {
    return new SellerAuthError(401, SELLER_LOGIN_DENIED);
}

function limited(): SellerAuthError {
    return new SellerAuthError(429, "Muitas tentativas.", 60);
}

function emailKey(value: string): string {
    return value.trim().toLowerCase();
}

async function admit(
    store: SellerAuthStore,
    account: GoogleAccount,
): Promise<SellerCandidate[]> {
    if (!account.emailVerified || !account.sub || !emailKey(account.email)) throw denied();
    const rows = await store.listCandidates(account.sub, emailKey(account.email));
    const admitted: SellerCandidate[] = [];
    for (const row of rows) {
        if (row.sellerGoogleId && row.sellerGoogleId !== account.sub) continue;
        if (!row.sellerGoogleId) {
            const bound = await store.bindGoogleId(row.partnershipId, account.sub);
            if (bound === "other") continue;
        }
        admitted.push({ ...row, sellerGoogleId: account.sub });
    }
    if (admitted.length === 0) throw denied();
    return admitted;
}

async function issuePanel(store: SellerAuthStore, candidate: SellerCandidate, now: Date): Promise<SellerLoginResult> {
    const session = partnerSecret();
    const expiresAt = new Date(now.getTime() + SELLER_SESSION_TTL_MS).toISOString();
    await store.insertSession({
        kind: "PANEL",
        venueId: candidate.venueId,
        partnershipId: candidate.partnershipId,
        digest: partnerTokenDigest(session),
        expiresAt,
        allowedIds: null,
        googleSub: null,
    });
    return { session, expiresAt, venue: { venueId: candidate.venueId, venueName: candidate.venueName } };
}

export async function loginSellerWithGoogle(
    store: SellerAuthStore,
    input: { credential: string; audience: string; ip: string },
    verify: GoogleTokenVerifier,
    limiter: OriginLimiter = sellerLoginLimiter,
    now: Date = new Date(),
    log: (event: SellerLoginLog) => void = () => undefined,
): Promise<SellerLoginResult> {
    if (!limiter.allow(`ip:${input.ip}`)) {
        log({ result: "rate_limited", venueCount: 0 });
        throw limited();
    }
    const account = await verify(input.credential, input.audience);
    if (!account) {
        log({ result: "denied", venueCount: 0 });
        throw denied();
    }
    try {
        const admitted = await admit(store, account);
        log({ result: "ok", venueCount: admitted.length });
        if (admitted.length === 1) return issuePanel(store, admitted[0], now);
        const selection = partnerSecret();
        await store.insertSession({
            kind: "SELECTION",
            venueId: null,
            partnershipId: null,
            digest: partnerTokenDigest(selection),
            expiresAt: new Date(now.getTime() + SELLER_SELECTION_TTL_MS).toISOString(),
            allowedIds: JSON.stringify(admitted.map((item) => ({
                partnershipId: item.partnershipId,
                venueId: item.venueId,
                venueName: item.venueName,
            }))),
            googleSub: account.sub,
        });
        return {
            venues: admitted.map((item) => ({ venueId: item.venueId, venueName: item.venueName })),
            selection,
        };
    } catch (error) {
        if (error instanceof SellerAuthError && error.status === 401) log({ result: "denied", venueCount: 0 });
        throw error;
    }
}

export async function openSellerVenue(
    store: SellerAuthStore,
    input: { selection: string; venueId: string; ip: string },
    limiter: OriginLimiter = sellerLoginLimiter,
    now: Date = new Date(),
    log: (event: SellerLoginLog) => void = () => undefined,
): Promise<Extract<SellerLoginResult, { session: string }>> {
    if (!limiter.allow(`ip:${input.ip}`)) {
        log({ result: "rate_limited", venueCount: 0 });
        throw limited();
    }
    const found = await store.findSession(partnerTokenDigest(input.selection || " "));
    if (!found || found.kind !== "SELECTION" || found.revokedAt || found.expiresAt <= now.toISOString() || !found.googleSub) {
        log({ result: "denied", venueCount: 0 });
        throw denied();
    }
    let allowed: Array<{ partnershipId: string; venueId: string; venueName: string }> = [];
    try {
        allowed = JSON.parse(found.allowedIds ?? "[]") as typeof allowed;
    } catch {
        allowed = [];
    }
    const match = allowed.find((item) => item.venueId === input.venueId);
    if (!match) {
        log({ result: "denied", venueCount: 0 });
        throw denied();
    }
    const venue = await store.stillActive(match.partnershipId, found.googleSub);
    if (!venue || venue.venueId !== match.venueId) {
        log({ result: "denied", venueCount: 0 });
        throw denied();
    }
    const session = partnerSecret();
    const expiresAt = new Date(now.getTime() + SELLER_SESSION_TTL_MS).toISOString();
    await store.insertSession({
        kind: "PANEL",
        venueId: match.venueId,
        partnershipId: match.partnershipId,
        digest: partnerTokenDigest(session),
        expiresAt,
        allowedIds: null,
        googleSub: null,
    });
    await store.revokeSession(partnerTokenDigest(input.selection), now.toISOString());
    log({ result: "ok", venueCount: 1 });
    return { session, expiresAt, venue: { venueId: match.venueId, venueName: match.venueName } };
}

export async function readSellerPanel(
    store: SellerAuthStore,
    session: string,
    now: Date = new Date(),
): Promise<{ partnershipId: string; venueId: string }> {
    if (!session) throw denied();
    const found = await store.findSession(partnerTokenDigest(session));
    if (!found || found.kind !== "PANEL" || found.revokedAt || found.expiresAt <= now.toISOString() || !found.partnershipId || !found.venueId) {
        throw denied();
    }
    return { partnershipId: found.partnershipId, venueId: found.venueId };
}

export async function readSellerPortal(
    store: SellerAuthStore,
    session: string,
    input: { limit?: number; cursor?: string } = {},
    now: Date = new Date(),
): Promise<PortalProjection> {
    const panel = await readSellerPanel(store, session, now);
    const projection = await store.projection(panel.partnershipId, input.limit, input.cursor);
    if (!projection) throw denied();
    return projection;
}

export async function readSellerReport(
    store: SellerAuthStore,
    session: string,
    input: { year: string; month: string },
    now: Date = new Date(),
): Promise<SellerReport> {
    const panel = await readSellerPanel(store, session, now);
    const orders = await store.ordersFor(panel.partnershipId);
    if (!orders) throw denied();
    return sellerReport(orders, input.year, input.month);
}

export async function readSellerReportTab(store: SellerAuthStore, session: string, query: SellerTabQuery) {
    const panel = await readSellerPanel(store, session);
    const report = await store.reportTab?.(panel, query);
    if (!report) throw denied();
    return report;
}
