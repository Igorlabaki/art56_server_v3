import { Prisma, PrismaClient } from "@prisma/client";
import { localDevHostname } from "../../functions/venue-domain-hostname";
import { localDateParts } from "../../functions/local-date";
import { wallClockDateIsoFromDate } from "../../functions/wall-clock-datetime";
import { loadSellerIncentiveRates } from "../../use-cases/sellers/seller-incentives";
import { partnerDigestEquals } from "../../functions/partner-credential";
import { partnerOperationAllowed, sellerOperationAllowed } from "../../functions/partner-permissions";
import { loadVenuePermissionCsv } from "../../middleware/partnerAccess";
import { currentCommissionCycle, netCommissionPaid, pendingCommissionCents } from "../../use-cases/partners/commission-cycle";
import {
    PortalIdentity,
    PortalOrder,
    PortalSessionRow,
    PortalStore,
    PORTAL_PLATFORM_HOST,
} from "../../use-cases/partners/portal";

type CommissionRow = {
    cycle: number;
    endedAt: Date | null;
    status: "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";
    basisCents: bigint;
    dueCents: bigint;
    rateBps: number;
    rateOrigin: string | null;
    movements: Array<{ kind: "PAY" | "REVERSE"; amountCents: bigint }>;
};

function readExpiry(after: Prisma.JsonValue | null): string | null {
    if (!after || typeof after !== "object" || Array.isArray(after)) return null;
    const value = (after as { expiresAt?: unknown }).expiresAt;
    return typeof value === "string" ? value : null;
}

function civilDate(date: Date): string {
    const parts = localDateParts(date);
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function currentCommission(rows: CommissionRow[]): CommissionRow | null {
    return currentCommissionCycle(rows);
}

function toOrder(row: {
    id: string;
    rateBps: number;
    rateOrigin?: string;
    sellerIncentives: boolean;
    proposal: { startDate: Date; eventCategory: string | null; type: string };
    commissions: CommissionRow[];
}): PortalOrder {
    const current = currentCommission(row.commissions);
    const date = row.sellerIncentives ? wallClockDateIsoFromDate(row.proposal.startDate) : civilDate(row.proposal.startDate);
    if (!current) {
        return {
            referralId: row.id,
            event: row.proposal.eventCategory ?? row.proposal.type,
            date,
            closed: false,
            rateBps: row.rateBps,
            ...(row.rateOrigin && { rateOrigin: row.rateOrigin }),
            basisCents: 0n,
            dueCents: 0n,
            status: "OPEN",
            generatedCents: 0n,
            voidCents: 0n,
            paidCents: 0n,
            pendingCents: 0n,
            reviewCents: 0n,
        };
    }
    const paid = netCommissionPaid(current.movements);
    const pending = pendingCommissionCents(current.status, current.dueCents, paid);
    return {
        referralId: row.id,
        event: row.proposal.eventCategory ?? row.proposal.type,
        date,
        closed: true,
        rateBps: current.rateBps,
        ...(current.rateOrigin && { rateOrigin: current.rateOrigin }),
        basisCents: current.basisCents,
        dueCents: current.dueCents,
        status: current.status,
        generatedCents: current.dueCents,
        voidCents: current.status === "VOID" ? current.dueCents : 0n,
        paidCents: paid,
        pendingCents: pending,
        reviewCents: current.status === "REVIEW" ? current.dueCents : 0n,
    };
}

type IdentitySource = {
    id: string;
    venueId: string;
    contactId: string | null;
    sellerName?: string | null;
    sellerManaged: boolean;
    enabled: boolean;
    accessVersion: number;
    revokedAt: Date | null;
    secretHash: Buffer | null;
    rateBps: number | null;
    publicCode: string;
    contact: { name: string; role: string | null; category: string | null } | null;
    venue: { name: string; domains: Array<{ hostname: string }> };
};

function toIdentity(row: IdentitySource, secretExpiresAt: string | null): PortalIdentity {
    const active = row.secretHash != null && row.revokedAt == null;
    return {
        partnershipId: row.id,
        venueId: row.venueId,
        venueName: row.venue.name,
        hosts: [...new Set([PORTAL_PLATFORM_HOST, ...row.venue.domains.map((domain) => domain.hostname)])],
        contactId: row.contactId,
        sellerManaged: row.sellerManaged,
        enabled: row.enabled,
        revoked: row.revokedAt != null,
        accessVersion: row.accessVersion,
        secretExpiresAt: active ? secretExpiresAt : null,
        hasSecret: active,
        rateBps: row.rateBps,
        publicCode: row.publicCode,
        profileName: row.sellerName ?? row.contact?.name ?? "",
        profileRole: row.contact?.role ?? null,
        profileCategory: row.contact?.category ?? null,
    };
}

const identitySelect = {
    id: true,
    venueId: true,
    sellerName: true,
    sellerManaged: true,
    contactId: true,
    enabled: true,
    accessVersion: true,
    revokedAt: true,
    secretHash: true,
    rateBps: true,
    publicCode: true,
    contact: { select: { name: true, role: true, category: true } },
    venue: {
        select: {
            name: true,
            domains: { where: { status: "ACTIVE" as const }, select: { hostname: true } },
        },
    },
} satisfies Prisma.PartnershipSelect;

export class PrismaPortalStore implements PortalStore {
    constructor(private prisma: PrismaClient) {}

    async findBySecret(venueKey: string, host: string, secretHash: Buffer): Promise<PortalIdentity | null> {
        const local = localDevHostname(host) === "localhost";
        const venue = await this.prisma.venue.findFirst({
            where: local || host === PORTAL_PLATFORM_HOST
                ? { name: venueKey }
                : { name: venueKey, domains: { some: { hostname: host, status: "ACTIVE" } } },
            select: { id: true },
        });
        if (!venue) return null;
        const row = await this.prisma.partnership.findFirst({
            where: { venueId: venue.id, secretHash },
            select: identitySelect,
        });
        if (!row?.secretHash || !partnerDigestEquals(Buffer.from(row.secretHash), secretHash)) return null;
        if (row.venueId !== venue.id) return null;
        const expiry = await this.expiryOf(row.id);
        return toIdentity(row, expiry);
    }

    async findByContact(venueKey: string, contactId: string): Promise<PortalIdentity | null> {
        const row = await this.prisma.partnership.findFirst({
            where: { contactId, venue: { name: venueKey } },
            select: identitySelect,
        });
        if (!row || row.contactId !== contactId || row.venue.name !== venueKey) return null;
        const expiry = await this.expiryOf(row.id);
        return toIdentity(row, expiry);
    }

    async findBySession(digest: Buffer): Promise<PortalSessionRow | null> {
        const row = await this.prisma.portalSession.findUnique({
            where: { digest },
            select: {
                version: true,
                expiresAt: true,
                revokedAt: true,
                partnership: { select: identitySelect },
            },
        });
        if (!row) return null;
        const expiry = await this.expiryOf(row.partnership.id);
        return {
            identity: toIdentity(row.partnership, expiry),
            version: row.version,
            expiresAt: row.expiresAt.toISOString(),
            revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
        };
    }

    async insertSession(input: {
        venueId: string;
        partnershipId: string;
        digest: Buffer;
        version: number;
        expiresAt: string;
    }): Promise<void> {
        await this.prisma.portalSession.create({
            data: {
                venueId: input.venueId,
                partnershipId: input.partnershipId,
                digest: input.digest,
                version: input.version,
                expiresAt: new Date(input.expiresAt),
            },
        });
    }

    async listOrders(partnershipId: string, referralId?: string): Promise<PortalOrder[]> {
        const rows = await this.prisma.referral.findMany({
            where: { partnershipId, id: referralId },
            select: {
                id: true,
                venueId: true,
                rateBps: true,
                sellerIncentives: true,
                proposal: { select: { startDate: true, endDate: true, rentalCategoryId: true, eventCategory: true, type: true } },
                commissions: {
                    select: {
                        cycle: true,
                        endedAt: true,
                        status: true,
                        basisCents: true,
                        dueCents: true,
                        rateBps: true,
                        rateOrigin: true,
                        movements: { select: { kind: true, amountCents: true } },
                    },
                },
            },
        });
        const open = rows.filter((row) => row.sellerIncentives && row.commissions.length === 0);
        if (!open.length) return rows.map(toOrder);
        const venueId = open[0].venueId;
        const categoryIds = [...new Set(open.flatMap(({ proposal }) => proposal.rentalCategoryId ? [proposal.rentalCategoryId] : []))];
        const estimate = await loadSellerIncentiveRates(this.prisma, { venueId, partnershipId }, categoryIds, new Date());
        return rows.map((row) => row.sellerIncentives && row.venueId === venueId && !row.commissions.length
            ? toOrder({ ...row, ...estimate(row.rateBps, row.proposal.rentalCategoryId, row.proposal) }) : toOrder(row));
    }

    async preview(userId: string, venueId: string, contactId: string): Promise<{ identity: PortalIdentity; allowed: boolean } | null> {
        const row = await this.prisma.partnership.findFirst({
            where: { venueId, contactId },
            select: identitySelect,
        });
        if (!row || row.venueId !== venueId || row.contactId !== contactId) return null;
        const csv = await loadVenuePermissionCsv(userId, venueId, this.prisma);
        const allowed = !!csv
            && partnerOperationAllowed(csv, "manage")
            && partnerOperationAllowed(csv, "ledger");
        const expiry = await this.expiryOf(row.id);
        return { identity: toIdentity(row, expiry), allowed };
    }

    async previewSeller(userId: string, venueId: string, sellerId: string): Promise<{ identity: PortalIdentity; allowed: boolean } | null> {
        const row = await this.prisma.partnership.findFirst({ where: { venueId, id: sellerId }, select: identitySelect });
        if (!row) return null;
        const csv = await loadVenuePermissionCsv(userId, venueId, this.prisma);
        const allowed = !!csv && sellerOperationAllowed(csv, "manage") && sellerOperationAllowed(csv, "ledger");
        return { identity: toIdentity(row, await this.expiryOf(row.id)), allowed };
    }

    async findSellerIdentity(partnershipId: string): Promise<PortalIdentity | null> {
        const row = await this.prisma.partnership.findFirst({
            where: { id: partnershipId, sellerManaged: true },
            select: identitySelect,
        });
        if (!row) return null;
        return toIdentity(row, await this.expiryOf(row.id));
    }

    private async expiryOf(partnershipId: string): Promise<string | null> {
        const audit = await this.prisma.partnerAudit.findFirst({
            where: { partnershipId, action: "ISSUE_ACCESS" },
            orderBy: { createdAt: "desc" },
            select: { after: true },
        });
        return readExpiry(audit?.after ?? null);
    }
}
