import { PrismaClient } from "@prisma/client";
import { sellerLinkTreeUrl } from "../../use-cases/sellers/seller-link-tree";
import { partnerDigestEquals } from "../../functions/partner-credential";
import { PrismaPortalStore } from "./partner-portal-in-prisma-repository";
import { readSellerTab } from "./seller-reports-in-prisma-repository";
import type { SellerReportScope, SellerTabQuery } from "../../use-cases/sellers/seller-report-tabs";
import { PortalError, readManagedPortal } from "../../use-cases/partners/portal";
import {
    SellerAuthStore,
    SellerCandidate,
    SellerSessionRow,
    SellerVenue,
} from "../../use-cases/sellers/seller-auth";

function asBuffer(value: Buffer | Uint8Array): Buffer {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

export class PrismaSellerAuthStore implements SellerAuthStore {
    private portal: PrismaPortalStore;

    constructor(private prisma: PrismaClient) {
        this.portal = new PrismaPortalStore(prisma);
    }

    async listCandidates(sub: string, email: string): Promise<SellerCandidate[]> {
        const rows = await this.prisma.partnership.findMany({
            where: {
                sellerManaged: true,
                enabled: true,
                revokedAt: null,
                AND: [{ OR: [{ sellerAccountId: null }, { sellerAccount: { is: { suspendedAt: null } } }] }],
                OR: [{ sellerGoogleId: sub }, { sellerGoogleId: null }],
            },
            select: {
                id: true,
                venueId: true,
                sellerGoogleId: true,
                sellerEmail: true,
                venue: { select: { name: true } },
            },
        });
        return rows
            .filter((row) => row.sellerGoogleId === sub || (row.sellerEmail ?? "").trim().toLowerCase() === email)
            .map((row) => ({
                partnershipId: row.id,
                venueId: row.venueId,
                venueName: row.venue.name,
                sellerGoogleId: row.sellerGoogleId,
            }));
    }

    async bindGoogleId(partnershipId: string, sub: string): Promise<"bound" | "same" | "other"> {
        const current = await this.prisma.partnership.findUnique({
            where: { id: partnershipId },
            select: { sellerGoogleId: true },
        });
        if (!current) return "other";
        if (current.sellerGoogleId === sub) return "same";
        if (current.sellerGoogleId) return "other";
        const updated = await this.prisma.partnership.updateMany({
            where: { id: partnershipId, sellerGoogleId: null },
            data: { sellerGoogleId: sub },
        });
        if (updated.count === 1) return "bound";
        const again = await this.prisma.partnership.findUnique({
            where: { id: partnershipId },
            select: { sellerGoogleId: true },
        });
        return again?.sellerGoogleId === sub ? "same" : "other";
    }

    async insertSession(input: {
        kind: "PANEL" | "SELECTION";
        venueId: string | null;
        partnershipId: string | null;
        digest: Buffer;
        expiresAt: string;
        allowedIds: string | null;
        googleSub: string | null;
    }): Promise<void> {
        await this.prisma.sellerSession.create({
            data: {
                kind: input.kind,
                venueId: input.venueId,
                partnershipId: input.partnershipId,
                digest: input.digest,
                expiresAt: new Date(input.expiresAt),
                allowedIds: input.allowedIds,
                googleSub: input.googleSub,
            },
        });
    }

    async findSession(digest: Buffer): Promise<SellerSessionRow | null> {
        const row = await this.prisma.sellerSession.findUnique({
            where: { digest },
            include: { partnership: { select: { sellerAccount: { select: { suspendedAt: true } } } } },
        });
        if (!row || !partnerDigestEquals(asBuffer(row.digest), digest)) return null;
        if (row.partnership?.sellerAccount?.suspendedAt) return null;
        return {
            kind: row.kind,
            venueId: row.venueId,
            partnershipId: row.partnershipId,
            expiresAt: row.expiresAt.toISOString(),
            revokedAt: row.revokedAt?.toISOString() ?? null,
            allowedIds: row.allowedIds,
            googleSub: row.googleSub,
        };
    }

    async revokeSession(digest: Buffer, at: string): Promise<void> {
        await this.prisma.sellerSession.updateMany({
            where: { digest, revokedAt: null },
            data: { revokedAt: new Date(at) },
        });
    }

    async stillActive(partnershipId: string, googleSub: string): Promise<SellerVenue | null> {
        const row = await this.prisma.partnership.findFirst({
            where: {
                id: partnershipId,
                sellerManaged: true,
                enabled: true,
                revokedAt: null,
                sellerGoogleId: googleSub,
                OR: [{ sellerAccountId: null }, { sellerAccount: { is: { suspendedAt: null } } }],
            },
            select: { venueId: true, venue: { select: { name: true } } },
        });
        if (!row) return null;
        return { venueId: row.venueId, venueName: row.venue.name };
    }

    async projection(partnershipId: string, limit?: number, cursor?: string) {
        const identity = await this.portal.findSellerIdentity(partnershipId);
        if (!identity) return null;
        try {
            const projection = await readManagedPortal(this.portal, identity, { limit, cursor });
            return { ...projection, linkTreeUrl: await sellerLinkTreeUrl(this.prisma, partnershipId) };
        } catch (error) {
            if (error instanceof PortalError) return null;
            throw error;
        }
    }

    async reportTab(scope: SellerReportScope, query: SellerTabQuery) {
        return readSellerTab(this.prisma, scope, query);
    }

    async ordersFor(partnershipId: string) {
        const identity = await this.portal.findSellerIdentity(partnershipId);
        if (!identity || !identity.enabled || identity.revoked || !identity.sellerManaged) return null;
        return this.portal.listOrders(partnershipId);
    }
}
