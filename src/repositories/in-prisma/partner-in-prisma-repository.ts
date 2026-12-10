import { Prisma, PrismaClient } from "@prisma/client";
import { partnerWritesEnabled } from "../../functions/partner-activation";
import { assertRateBps } from "../../functions/partner-commission";
import {
    PartnerLinkError,
    assertNoClientPii,
    canonicalPartnerCode,
    partnerCodeDigest,
} from "../../functions/partner-link";

export interface CreatePartnershipInput {
    venueId: string;
    contactId: string;
    publicCode: string;
    rateBps?: number | null;
}

export interface CreateReferralInput {
    venueId: string;
    partnershipId: string;
    proposalId: string;
    rateBps: number;
    rateVersion: number;
    partnerLabel: string;
    attributedAt: Date;
}

export interface CreateSubmissionInput {
    venueId: string;
    proposalId: string;
    keyHash: Buffer;
    requestHash: Buffer;
    outcome: "CREATED" | "REPLAY" | "CONFLICT" | "REJECTED";
    response: Record<string, unknown>;
}

export class PrismaPartnerRepository {
    constructor(private prisma: PrismaClient) {}

    private assertWrites(): void {
        if (!partnerWritesEnabled()) throw new PartnerLinkError("WRITES_DISABLED");
    }

    async measureCommercial(venueId?: string): Promise<{ count: number; totalAmount: number }> {
        const where = venueId ? { venueId } : {};
        const [count, aggregate] = await Promise.all([
            this.prisma.proposal.count({ where }),
            this.prisma.proposal.aggregate({ where, _sum: { totalAmount: true } }),
        ]);
        return { count, totalAmount: aggregate._sum.totalAmount ?? 0 };
    }

    async createPartnership(input: CreatePartnershipInput) {
        this.assertWrites();
        if (input.rateBps != null) assertRateBps(input.rateBps);
        const contact = await this.prisma.contact.findUnique({
            where: { id: input.contactId },
            select: { venueId: true },
        });
        if (!contact || contact.venueId !== input.venueId) throw new PartnerLinkError("CROSS_VENUE");
        const publicCode = canonicalPartnerCode(input.publicCode);
        const publicDigest = partnerCodeDigest(publicCode);
        const [samePair, sameCode] = await Promise.all([
            this.prisma.partnership.findFirst({
                where: { venueId: input.venueId, contactId: input.contactId },
                select: { id: true },
            }),
            this.prisma.partnership.findUnique({
                where: { publicDigest },
                select: { id: true },
            }),
        ]);
        if (samePair || sameCode) throw new PartnerLinkError("DUPLICATE");
        try {
            return await this.prisma.partnership.create({
                data: {
                    venueId: input.venueId,
                    contactId: input.contactId,
                    publicCode,
                    publicDigest,
                    rateBps: input.rateBps ?? null,
                    enabled: false,
                },
            });
        } catch (error) {
            throw this.asDuplicate(error);
        }
    }

    async createReferral(input: CreateReferralInput) {
        this.assertWrites();
        assertRateBps(input.rateBps);
        const [partnership, proposal, existing] = await Promise.all([
            this.prisma.partnership.findUnique({
                where: { id: input.partnershipId },
                select: { venueId: true, enabled: true },
            }),
            this.prisma.proposal.findUnique({
                where: { id: input.proposalId },
                select: { venueId: true },
            }),
            this.prisma.referral.findUnique({
                where: { proposalId: input.proposalId },
                select: { id: true },
            }),
        ]);
        if (!partnership || partnership.venueId !== input.venueId) throw new PartnerLinkError("CROSS_VENUE");
        if (!partnership.enabled) throw new PartnerLinkError("DISABLED");
        if (!proposal || proposal.venueId !== input.venueId) throw new PartnerLinkError("CROSS_VENUE");
        if (existing) throw new PartnerLinkError("DUPLICATE");
        try {
            return await this.prisma.referral.create({
                data: {
                    venueId: input.venueId,
                    partnershipId: input.partnershipId,
                    proposalId: input.proposalId,
                    rateBps: input.rateBps,
                    rateVersion: input.rateVersion,
                    partnerLabel: input.partnerLabel,
                    attributedAt: input.attributedAt,
                },
            });
        } catch (error) {
            throw this.asDuplicate(error);
        }
    }

    async createSubmission(input: CreateSubmissionInput) {
        this.assertWrites();
        assertNoClientPii(input.response);
        const proposal = await this.prisma.proposal.findUnique({
            where: { id: input.proposalId },
            select: { venueId: true },
        });
        if (!proposal || proposal.venueId !== input.venueId) throw new PartnerLinkError("CROSS_VENUE");
        const [sameKey, sameProposal] = await Promise.all([
            this.prisma.partnerSubmission.findFirst({
                where: { venueId: input.venueId, keyHash: input.keyHash },
                select: { id: true },
            }),
            this.prisma.partnerSubmission.findUnique({
                where: { proposalId: input.proposalId },
                select: { id: true },
            }),
        ]);
        if (sameKey || sameProposal) throw new PartnerLinkError("DUPLICATE");
        try {
            return await this.prisma.partnerSubmission.create({
                data: {
                    venueId: input.venueId,
                    proposalId: input.proposalId,
                    keyHash: input.keyHash,
                    requestHash: input.requestHash,
                    outcome: input.outcome,
                    response: input.response as Prisma.InputJsonValue,
                },
            });
        } catch (error) {
            throw this.asDuplicate(error);
        }
    }

    private asDuplicate(error: unknown): unknown {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            return new PartnerLinkError("DUPLICATE");
        }
        return error;
    }
}
