import { Prisma, PrismaClient } from "@prisma/client";
import { partnerWritesEnabled } from "../../functions/partner-activation";
import { PartnerAccessError, partnerDigestEquals } from "../../functions/partner-credential";
import { PartnerLinkError } from "../../functions/partner-link";
import { minimizeAudit } from "./partner-access-audit";
import {
    PartnerAccessRepository,
    PartnerContactRow,
    PartnershipView,
    PortalSessionView,
} from "../interface/partner-repository-interface";

function readExpiry(after: Prisma.JsonValue | null): string | null {
    if (!after || typeof after !== "object" || Array.isArray(after)) return null;
    const value = after.expiresAt;
    return typeof value === "string" ? value : null;
}

type PartnershipRow = {
    id: string;
    venueId: string;
    contactId: string | null;
    sellerName?: string | null;
    sellerManaged?: boolean;
    enabled: boolean;
    rateBps: number | null;
    publicCode: string;
    version: number;
    accessVersion: number;
    secretHash: Buffer | null;
    revokedAt: Date | null;
};

export class PrismaPartnerAccessRepository implements PartnerAccessRepository {
    constructor(
        private prisma: PrismaClient,
        private options: { partnerWriteGate?: boolean } = {},
    ) {}

    private assertWrites(): void {
        if (!partnerWritesEnabled()) throw new PartnerLinkError("WRITES_DISABLED");
    }

    private assertCredentialWrites(): void {
        if (this.options.partnerWriteGate === false) return;
        this.assertWrites();
    }

    async findContact(contactId: string): Promise<PartnerContactRow | null> {
        const contact = await this.prisma.contact.findUnique({
            where: { id: contactId },
            select: { id: true, venueId: true, type: true },
        });
        if (!contact) return null;
        return { id: contact.id, venueId: contact.venueId, type: contact.type };
    }

    async findPartnership(venueId: string, contactId: string): Promise<PartnershipView | null> {
        const row = await this.prisma.partnership.findFirst({
            where: { venueId, contactId },
        });
        return row ? this.toView(row) : null;
    }

    async findPartnershipById(id: string): Promise<PartnershipView | null> {
        const row = await this.prisma.partnership.findUnique({ where: { id } });
        return row ? this.toView(row) : null;
    }

    async findBySecret(venueId: string, secretHash: Buffer): Promise<PartnershipView | null> {
        const row = await this.prisma.partnership.findFirst({
            where: { venueId, secretHash },
        });
        if (!row?.secretHash || !partnerDigestEquals(Buffer.from(row.secretHash), secretHash)) return null;
        return this.toView(row);
    }

    async createConfigured(input: {
        venueId: string;
        contactId: string | null;
        sellerName?: string;
        publicCode: string;
        publicDigest: Buffer;
        enabled: boolean;
        rateBps: number | null;
        actorId: string;
    }): Promise<PartnershipView> {
        this.assertWrites();
        const contact = input.contactId === null
            ? null
            : await this.prisma.contact.findFirst({
                where: { id: input.contactId, venueId: input.venueId, type: "SUPPLIER" },
                select: { name: true },
            });
        if (input.contactId !== null && !contact) throw new PartnerLinkError("CROSS_VENUE");
        const sellerName = input.sellerName?.trim() ?? contact?.name.trim().slice(0, 120);
        if (!sellerName || sellerName.length > 120) {
            throw new PartnerAccessError("UNPROCESSABLE", "INVALID_SELLER_NAME", "Vendedor", "Informe um nome de até 120 caracteres.");
        }
        try {
            const created = await this.prisma.partnership.create({
                data: {
                    venueId: input.venueId,
                    contactId: input.contactId,
                    sellerName,
                    publicCode: input.publicCode,
                    publicDigest: input.publicDigest,
                    enabled: input.enabled,
                    rateBps: input.rateBps,
                    version: 1,
                },
            });
            await this.audit(created.venueId, created.id, input.actorId, "SAVE_PARTNER", {
                enabled: created.enabled,
                rateBps: created.rateBps,
                version: created.version,
            });
            return this.toView(created);
        } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                throw new PartnerLinkError("DUPLICATE");
            }
            throw error;
        }
    }

    async updateConfig(input: {
        id: string;
        expectedVersion: number;
        enabled: boolean;
        rateBps: number | null;
        actorId: string;
    }): Promise<PartnershipView | null> {
        this.assertWrites();
        const updated = await this.prisma.partnership.updateMany({
            where: { id: input.id, version: input.expectedVersion },
            data: {
                enabled: input.enabled,
                rateBps: input.rateBps,
                version: { increment: 1 },
            },
        });
        if (updated.count !== 1) return null;
        const row = await this.prisma.partnership.findUnique({ where: { id: input.id } });
        if (!row) return null;
        await this.audit(row.venueId, row.id, input.actorId, "SAVE_PARTNER", {
            enabled: row.enabled,
            rateBps: row.rateBps,
            version: row.version,
        });
        return this.toView(row);
    }

    async rotateSecret(input: {
        id: string;
        expectedVersion: number;
        secretHash: Buffer;
        expiresAt: string;
        actorId: string;
    }): Promise<PartnershipView | null> {
        this.assertCredentialWrites();
        const current = await this.prisma.partnership.findUnique({ where: { id: input.id } });
        if (!current || current.version !== input.expectedVersion) return null;
        const updated = await this.prisma.partnership.updateMany({
            where: { id: input.id, version: input.expectedVersion },
            data: {
                secretHash: input.secretHash,
                accessVersion: { increment: 1 },
                version: { increment: 1 },
                revokedAt: null,
            },
        });
        if (updated.count !== 1) return null;
        await this.prisma.portalSession.updateMany({
            where: { partnershipId: input.id, revokedAt: null },
            data: { revokedAt: new Date() },
        });
        const row = await this.prisma.partnership.findUnique({ where: { id: input.id } });
        if (!row) return null;
        await this.audit(row.venueId, row.id, input.actorId, "ISSUE_ACCESS", {
            expiresAt: input.expiresAt,
            accessVersion: row.accessVersion,
            version: row.version,
        });
        return this.toView(row);
    }

    async revokeSecret(input: {
        id: string;
        expectedVersion: number;
        actorId: string;
        revokedAt: string;
    }): Promise<"revoked" | "already" | "conflict"> {
        this.assertCredentialWrites();
        const current = await this.prisma.partnership.findUnique({ where: { id: input.id } });
        if (!current || current.version !== input.expectedVersion) return "conflict";
        if (!current.secretHash || current.revokedAt) return "already";
        const updated = await this.prisma.partnership.updateMany({
            where: {
                id: input.id,
                version: input.expectedVersion,
                revokedAt: null,
                secretHash: { not: null },
            },
            data: {
                secretHash: null,
                revokedAt: new Date(input.revokedAt),
                accessVersion: { increment: 1 },
            },
        });
        if (updated.count !== 1) {
            const again = await this.prisma.partnership.findUnique({ where: { id: input.id } });
            if (again && again.version === input.expectedVersion && (!again.secretHash || again.revokedAt)) {
                return "already";
            }
            return "conflict";
        }
        await this.prisma.portalSession.updateMany({
            where: { partnershipId: input.id, revokedAt: null },
            data: { revokedAt: new Date(input.revokedAt) },
        });
        await this.audit(current.venueId, current.id, input.actorId, "REVOKE_ACCESS", {
            version: current.version,
        });
        return "revoked";
    }

    async secretMatches(partnershipId: string, secretHash: Buffer): Promise<boolean> {
        const row = await this.prisma.partnership.findUnique({
            where: { id: partnershipId },
            select: { secretHash: true, revokedAt: true },
        });
        if (!row?.secretHash || row.revokedAt) return false;
        return partnerDigestEquals(Buffer.from(row.secretHash), secretHash);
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

    async findSession(digest: Buffer): Promise<PortalSessionView | null> {
        const row = await this.prisma.portalSession.findUnique({ where: { digest } });
        if (!row) return null;
        return {
            partnershipId: row.partnershipId,
            venueId: row.venueId,
            version: row.version,
            expiresAt: row.expiresAt.toISOString(),
            revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
        };
    }

    async countBalances(partnershipId: string): Promise<number> {
        return this.prisma.partnerCommission.count({
            where: { referral: { partnershipId } },
        });
    }

    private async toView(row: PartnershipRow): Promise<PartnershipView> {
        const audit = await this.prisma.partnerAudit.findFirst({
            where: { partnershipId: row.id, action: "ISSUE_ACCESS" },
            orderBy: { createdAt: "desc" },
            select: { after: true },
        });
        const active = row.secretHash != null && row.revokedAt == null;
        return {
            id: row.id,
            venueId: row.venueId,
            contactId: row.contactId,
            sellerName: row.sellerName,
            sellerManaged: row.sellerManaged,
            enabled: row.enabled,
            rateBps: row.rateBps,
            publicCode: row.publicCode,
            version: row.version,
            accessVersion: row.accessVersion,
            hasSecret: active,
            revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
            secretExpiresAt: active ? readExpiry(audit?.after ?? null) : null,
        };
    }

    private async audit(
        venueId: string,
        partnershipId: string,
        actorId: string,
        action: string,
        after: Record<string, string | number | boolean | null>,
    ): Promise<void> {
        await this.prisma.partnerAudit.create({
            data: {
                venueId,
                partnershipId,
                action,
                actorId,
                after: minimizeAudit(after) as Prisma.InputJsonValue,
            },
        });
    }
}
