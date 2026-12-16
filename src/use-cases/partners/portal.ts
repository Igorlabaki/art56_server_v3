import { createHash } from "crypto";
import { partnerAccessEnabled } from "../../functions/partner-activation";
import {
    PARTNER_SESSION_TTL_MS,
    partnerDigestEquals,
    partnerSecret,
    partnerTokenDigest,
} from "../../functions/partner-credential";
import { localDevHostname, normalizeVenueHostname } from "../../functions/venue-domain-hostname";
import { createOriginLimiter, OriginLimiter } from "../../functions/public-surface-limit";

export const PORTAL_DENIED = "Credencial inválida.";
export const PORTAL_FORBIDDEN = "Acesso negado.";
export const PORTAL_DISABLED = "Acesso desativado.";
export const PORTAL_PLATFORM_HOST = "event-hub-dashboard.vercel.app";

const ITEM_KEYS = ["ref", "event", "date", "closed", "rateBps", "basis", "amount", "status", "rateOrigin"] as const;
const SUMMARY_KEYS = ["requests", "closed", "generated", "void", "paid", "pending", "review"] as const;

export const portalAttemptLimiter = createOriginLimiter(8, 60_000);

export class PortalError extends Error {
    readonly status: number;
    readonly retryAfter: number | null;

    constructor(
        readonly errorCode: "INVALID_CREDENTIAL" | "FORBIDDEN" | "NOT_FOUND" | "RATE_LIMITED" | "BAD_REQUEST" | "DISABLED",
        message: string,
        status: number,
        retryAfter: number | null = null,
    ) {
        super(message);
        this.name = "PortalError";
        this.status = status;
        this.retryAfter = retryAfter;
    }
}

export type PortalIdentity = {
    partnershipId: string;
    venueId: string;
    venueName: string;
    hosts: string[];
    contactId: string | null;
    sellerManaged?: boolean;
    enabled: boolean;
    revoked: boolean;
    accessVersion: number;
    secretExpiresAt: string | null;
    hasSecret: boolean;
    rateBps: number | null;
    publicCode: string;
    profileName: string;
    profileRole: string | null;
    profileCategory: string | null;
};

export type PortalOrderStatus = "OPEN" | "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";

export type PortalOrder = {
    referralId: string;
    event: string;
    date: string;
    closed: boolean;
    rateBps: number;
    rateOrigin?: string;
    basisCents: bigint;
    dueCents: bigint;
    status: PortalOrderStatus;
    generatedCents: bigint;
    voidCents: bigint;
    paidCents: bigint;
    pendingCents: bigint;
    reviewCents: bigint;
};

export type PortalSessionRow = {
    identity: PortalIdentity;
    version: number;
    expiresAt: string;
    revokedAt: string | null;
};

export interface PortalStore {
    findBySecret(venueKey: string, host: string, secretHash: Buffer): Promise<PortalIdentity | null>;
    findByContact(venueKey: string, contactId: string): Promise<PortalIdentity | null>;
    findBySession(digest: Buffer): Promise<PortalSessionRow | null>;
    insertSession(input: {
        venueId: string;
        partnershipId: string;
        digest: Buffer;
        version: number;
        expiresAt: string;
    }): Promise<void>;
    listOrders(partnershipId: string): Promise<PortalOrder[]>;
    preview(userId: string, venueId: string, contactId: string): Promise<{ identity: PortalIdentity; allowed: boolean } | null>;
    previewSeller?(userId: string, venueId: string, sellerId: string): Promise<{ identity: PortalIdentity; allowed: boolean } | null>;
}

export type PortalItem = {
    ref: string;
    event: string;
    date: string;
    closed: boolean;
    rateBps: number;
    rateOrigin?: string;
    basis: string;
    amount: string;
    status: PortalOrderStatus;
};

export type PortalSummary = {
    requests: number;
    closed: number;
    generated: string;
    void: string;
    paid: string;
    pending: string;
    review: string;
};

export type PortalProjection = {
    venue: { name: string; host: string };
    profile: { name: string; role: string | null; category: string | null };
    publicCode: string;
    rateBps: number | null;
    summary: PortalSummary;
    items: PortalItem[];
    nextCursor: string | null;
};

export type PortalSessionIssued = {
    session: string;
    expiresAt: string;
};

function denied(): PortalError {
    return new PortalError("INVALID_CREDENTIAL", PORTAL_DENIED, 401);
}

function disabled(): PortalError {
    return new PortalError("DISABLED", PORTAL_DISABLED, 404);
}

function forbidden(): PortalError {
    return new PortalError("FORBIDDEN", PORTAL_FORBIDDEN, 403);
}

export function opaqueRef(referralId: string): string {
    return createHash("sha256").update(referralId, "utf8").digest("base64url").slice(0, 10);
}

function bindOf(partnershipId: string): string {
    return createHash("sha256").update(`portal:${partnershipId}`, "utf8").digest("hex").slice(0, 16);
}

function bareHost(raw: string): string {
    let value = raw.trim().toLowerCase();
    value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    value = value.split("/")[0] ?? "";
    value = value.replace(/:\d+$/, "");
    if (value.endsWith(".")) value = value.slice(0, -1);
    return value;
}

function platformHost(raw: string): string | null {
    return bareHost(raw) === PORTAL_PLATFORM_HOST ? PORTAL_PLATFORM_HOST : null;
}

function originHost(raw: string | undefined): string | null {
    if (!raw) return null;
    const platform = platformHost(raw);
    if (platform) return platform;
    const normalized = normalizeVenueHostname(raw);
    return normalized.ok ? normalized.hostname : null;
}

function portalHostname(raw: string): string | null {
    const platform = platformHost(raw);
    if (platform) return platform;
    const normalized = normalizeVenueHostname(raw);
    if (normalized.ok) return normalized.hostname;
    return localDevHostname(raw);
}

function hostAllowed(origin: string | undefined, hosts: string[]): boolean {
    if (!origin) return true;
    if (localDevHostname(origin)) return true;
    const host = originHost(origin);
    return host !== null && hosts.includes(host);
}

function live(identity: PortalIdentity, now: Date): boolean {
    if (!identity.enabled || identity.revoked || !identity.hasSecret || !identity.secretExpiresAt) return false;
    return identity.secretExpiresAt > now.toISOString();
}

function summarize(orders: PortalOrder[]): PortalSummary {
    let generated = 0n;
    let voided = 0n;
    let paid = 0n;
    let pending = 0n;
    let review = 0n;
    let closed = 0;
    for (const order of orders) {
        if (order.closed) closed += 1;
        generated += order.generatedCents;
        voided += order.voidCents;
        paid += order.paidCents;
        pending += order.pendingCents;
        review += order.reviewCents;
    }
    return {
        requests: orders.length,
        closed,
        generated: generated.toString(),
        void: voided.toString(),
        paid: paid.toString(),
        pending: pending.toString(),
        review: review.toString(),
    };
}

export function toPortalItem(order: PortalOrder): PortalItem {
    const item: PortalItem = {
        ref: opaqueRef(order.referralId),
        event: order.event,
        date: order.date,
        closed: order.closed,
        rateBps: order.rateBps,
        ...(order.rateOrigin && { rateOrigin: order.rateOrigin }),
        basis: order.basisCents.toString(),
        amount: order.dueCents.toString(),
        status: order.status,
    };
    const keys = Object.keys(item);
    if (keys.some((key) => !ITEM_KEYS.includes(key as typeof ITEM_KEYS[number]))) {
        throw denied();
    }
    return item;
}

function project(identity: PortalIdentity, orders: PortalOrder[], limit: number | undefined, cursor: string | undefined, host: string): PortalProjection {
    const summary = summarize(orders);
    const summaryKeys = Object.keys(summary);
    if (summaryKeys.length !== SUMMARY_KEYS.length || summaryKeys.some((key) => !SUMMARY_KEYS.includes(key as typeof SUMMARY_KEYS[number]))) {
        throw denied();
    }
    const sorted = [...orders].sort((left, right) => {
        if (left.date !== right.date) return right.date < left.date ? -1 : 1;
        return opaqueRef(right.referralId) < opaqueRef(left.referralId) ? -1 : 1;
    });
    const pageSize = limit ?? 20;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
        throw new PortalError("BAD_REQUEST", "O limite fica entre 1 e 50.", 400);
    }
    let start = 0;
    if (cursor) {
        const decoded = decodeCursor(cursor);
        if (!decoded || !partnerDigestEquals(Buffer.from(decoded.bind), Buffer.from(bindOf(identity.partnershipId)))) {
            throw denied();
        }
        const index = sorted.findIndex((order) => order.date === decoded.date && opaqueRef(order.referralId) === decoded.ref);
        if (index < 0) throw denied();
        start = index + 1;
    }
    const page = sorted.slice(start, start + pageSize);
    const last = page[page.length - 1];
    const nextCursor = start + pageSize < sorted.length && last
        ? encodeCursor({ bind: bindOf(identity.partnershipId), date: last.date, ref: opaqueRef(last.referralId) })
        : null;
    const shownHost = identity.hosts.includes(host) ? host : identity.hosts[0] ?? "";
    return {
        venue: { name: identity.venueName, host: shownHost },
        profile: {
            name: identity.profileName,
            role: identity.profileRole,
            category: identity.profileCategory,
        },
        publicCode: identity.publicCode,
        rateBps: identity.rateBps,
        summary,
        items: page.map(toPortalItem),
        nextCursor,
    };
}

function encodeCursor(payload: { bind: string; date: string; ref: string }): string {
    return Buffer.from(JSON.stringify({ v: 1, ...payload }), "utf8").toString("base64url");
}

function decodeCursor(raw: string): { bind: string; date: string; ref: string } | null {
    try {
        const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
            v?: number;
            bind?: string;
            date?: string;
            ref?: string;
        };
        if (parsed.v !== 1 || !parsed.bind || !parsed.date || !parsed.ref) return null;
        if (parsed.bind.length !== 16) return null;
        return { bind: parsed.bind, date: parsed.date, ref: parsed.ref };
    } catch {
        return null;
    }
}

export async function openPortalSession(
    store: PortalStore,
    input: { secret: string; venueKey: string; host: string; origin?: string; ip: string; requireSeller?: boolean },
    limiter: OriginLimiter = portalAttemptLimiter,
    now: Date = new Date(),
): Promise<PortalSessionIssued> {
    if (input.requireSeller) throw denied();
    if (!partnerAccessEnabled()) throw denied();
    const digest = partnerTokenDigest(input.secret || " ");
    if (!limiter.allow(`ip:${input.ip}`) || !limiter.allow(`digest:${digest.toString("hex")}`)) {
        throw new PortalError("RATE_LIMITED", "Muitas tentativas.", 429, 60);
    }
    const hostname = portalHostname(input.host);
    if (!hostname) throw denied();
    if (hostname === "localhost") {
        if (input.origin && !localDevHostname(input.origin)) throw denied();
    } else if (!hostAllowed(input.origin, [hostname])) throw denied();
    const identity = await store.findBySecret(input.venueKey, hostname, digest);
    if (!identity || !live(identity, now)) throw denied();
    if (input.requireSeller && !identity.sellerManaged) throw denied();
    if (hostname !== "localhost" && !identity.hosts.includes(hostname)) throw denied();
    const session = partnerSecret();
    const expiresAt = new Date(now.getTime() + PARTNER_SESSION_TTL_MS).toISOString();
    await store.insertSession({
        venueId: identity.venueId,
        partnershipId: identity.partnershipId,
        digest: partnerTokenDigest(session),
        version: identity.accessVersion,
        expiresAt,
    });
    return { session, expiresAt };
}

export async function openFixedPortal(
    store: PortalStore,
    input: { venueKey?: string; contactId?: string; ip: string },
    limiter: OriginLimiter = portalAttemptLimiter,
): Promise<PortalProjection> {
    if (!partnerAccessEnabled()) throw disabled();
    if (!limiter.allow(`ip:${input.ip}`)) {
        throw new PortalError("RATE_LIMITED", "Muitas tentativas.", 429, 60);
    }
    const venueKey = input.venueKey?.trim() ?? "";
    const contactId = input.contactId?.trim() ?? "";
    if (!venueKey || !contactId) throw disabled();
    const identity = await store.findByContact(venueKey, contactId);
    if (!identity || !identity.enabled || identity.contactId !== contactId || identity.venueName !== venueKey) {
        throw disabled();
    }
    if (identity.sellerManaged) throw disabled();
    const orders = await store.listOrders(identity.partnershipId);
    return project(identity, orders, undefined, undefined, identity.hosts[0] ?? "");
}

export async function readManagedPortal(
    store: PortalStore,
    identity: PortalIdentity,
    input: { limit?: number; cursor?: string } = {},
): Promise<PortalProjection> {
    if (!identity.enabled || identity.revoked || !identity.sellerManaged) throw denied();
    const orders = await store.listOrders(identity.partnershipId);
    return project(identity, orders, input.limit, input.cursor, identity.hosts[0] ?? "");
}

export async function readPortal(
    store: PortalStore,
    input: {
        session: string;
        limit?: number;
        cursor?: string;
        origin?: string;
        partnerId?: string;
        venueId?: string;
        requireSeller?: boolean;
    },
    now: Date = new Date(),
): Promise<PortalProjection> {
    if (!input.requireSeller && !partnerAccessEnabled()) throw denied();
    if (input.partnerId || input.venueId) throw denied();
    if (!input.session) throw denied();
    const found = await store.findBySession(partnerTokenDigest(input.session));
    if (!found || found.revokedAt || found.expiresAt <= now.toISOString()) throw denied();
    if (input.requireSeller && !found.identity.sellerManaged) throw denied();
    if (!live(found.identity, now) || found.version !== found.identity.accessVersion) throw denied();
    if (!hostAllowed(input.origin, found.identity.hosts)) throw denied();
    const orders = await store.listOrders(found.identity.partnershipId);
    const host = localDevHostname(input.origin ?? "") ?? originHost(input.origin) ?? found.identity.hosts[0] ?? "";
    return project(found.identity, orders, input.limit, input.cursor, host);
}

export async function previewPortal(
    store: PortalStore,
    input: { userId: string; venueId: string; contactId: string; limit?: number; cursor?: string },
): Promise<PortalProjection> {
    if (!partnerAccessEnabled() || !input.userId) throw forbidden();
    const gate = await store.preview(input.userId, input.venueId, input.contactId);
    if (!gate) throw new PortalError("NOT_FOUND", "Recurso indisponivel.", 404);
    if (!gate.allowed) throw forbidden();
    const orders = await store.listOrders(gate.identity.partnershipId);
    return project(gate.identity, orders, input.limit, input.cursor, gate.identity.hosts[0] ?? "");
}

export async function previewSellerPortal(
    store: PortalStore,
    input: { userId: string; venueId: string; sellerId: string; limit?: number; cursor?: string },
): Promise<PortalProjection> {
    if (!input.userId) throw forbidden();
    const gate = await store.previewSeller?.(input.userId, input.venueId, input.sellerId);
    if (!gate) throw new PortalError("NOT_FOUND", "Recurso indisponivel.", 404);
    if (!gate.allowed) throw forbidden();
    const orders = await store.listOrders(gate.identity.partnershipId);
    return project(gate.identity, orders, input.limit, input.cursor, gate.identity.hosts[0] ?? "");
}
