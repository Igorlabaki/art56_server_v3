import { Prisma, PrismaClient } from "@prisma/client";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { PartnerMoneyError } from "../../functions/partner-commission";
import { partnerWritesEnabled } from "../../functions/partner-activation";
import { minimizePartnerAudit } from "../../functions/partner-permissions";
import { proposalBasisCents } from "./reconcile";

const COMMERCIAL_KEYS = [
    "basePrice",
    "extraHourPrice",
    "extraHoursQty",
    "extraHourPriceCents",
    "discountPercent",
    "discountAmount",
    "totalAmount",
] as const;

type CommissionDb = Prisma.TransactionClient | PrismaClient;

type CommercialPatch = Partial<Record<(typeof COMMERCIAL_KEYS)[number] | "type", unknown>> & {
    servicesChanged?: boolean;
    optionChanged?: boolean;
};

export function assertCommissionPayable(status: string): void {
    if (status !== "DUE") throw new HttpConflictError("Obrigação");
}

export async function protectClosedCommission(
    db: CommissionDb,
    proposalId: string,
    patch: CommercialPatch = {},
): Promise<void> {
    if (!partnerWritesEnabled()) return;
    const proposal = await db.proposal.findFirst({
        where: { id: proposalId },
        select: {
            id: true,
            venueId: true,
            type: true,
            basePrice: true,
            extraHourPrice: true,
            extraHoursQty: true,
            discountPercent: true,
        },
    });
    if (!proposal) return;
    if (typeof patch.type === "string" && patch.type !== proposal.type) {
        if (await commissionCount(db, proposal.venueId, proposalId)) {
            throw new HttpConflictError("Historico de parceria");
        }
    }
    const servicesChanged = patch.servicesChanged === true || patch.optionChanged === true;
    const mentioned = COMMERCIAL_KEYS.some((key) => patch[key] !== undefined);
    if (!mentioned && !servicesChanged) return;

    const active = await activeCommission(db, proposal.venueId, proposalId);
    if (!active) return;
    const next = {
        ...proposal,
        basePrice: numberOr(patch.basePrice, proposal.basePrice),
        extraHourPrice: numberOr(patch.extraHourPrice, proposal.extraHourPrice),
        extraHoursQty: numberOr(patch.extraHoursQty, proposal.extraHoursQty),
        discountPercent: numberOr(patch.discountPercent, proposal.discountPercent),
    };
    let observed: bigint | null = null;
    try {
        observed = proposalBasisCents(next);
    } catch (error) {
        if (!(error instanceof PartnerMoneyError)) throw error;
    }
    const drifted = observed === null || observed !== active.basisCents;
    if (!drifted && !servicesChanged) return;
    if (active.status === "REVIEW" || active.status === "VOID") return;
    const marked = await db.partnerCommission.updateMany({
        where: { id: active.id, version: active.version, activeKey: active.referralId },
        data: { status: "REVIEW", version: { increment: 1 } },
    });
    if (marked.count !== 1) throw new HttpConflictError("Obrigação");
    await db.partnerAudit.create({
        data: {
            venueId: proposal.venueId,
            partnershipId: active.partnershipId,
            commissionId: active.id,
            action: "commission.divergence",
            systemOrigin: true,
            after: minimizePartnerAudit({
                cycle: active.cycle,
                status: "REVIEW",
                basisCents: active.basisCents.toString(),
                dueCents: active.dueCents.toString(),
                observedBasisCents: observed?.toString() ?? null,
            }) as Prisma.InputJsonValue,
        },
    });
}

export async function assertProposalHistoryKept(db: CommissionDb, proposalId: string): Promise<void> {
    if (!partnerWritesEnabled()) return;
    const proposal = await db.proposal.findFirst({
        where: { id: proposalId },
        select: { venueId: true },
    });
    if (!proposal) return;
    if (await commissionCount(db, proposal.venueId, proposalId)) {
        throw new HttpConflictError("Historico de parceria");
    }
}

export type VenueCommissionInspection = {
    commissionId: string;
    proposalId: string;
    cycle: number;
    status: string;
    basisCents: bigint;
    dueCents: bigint;
    observedBasisCents: bigint | null;
    divergent: boolean;
};

export async function inspectVenueCommissions(db: CommissionDb, venueId: string): Promise<VenueCommissionInspection[]> {
    const rows = await db.partnerCommission.findMany({
        where: { venueId },
        select: {
            id: true,
            cycle: true,
            status: true,
            basisCents: true,
            dueCents: true,
            referral: { select: { proposalId: true } },
        },
    });
    const inspections: VenueCommissionInspection[] = [];
    for (const row of rows) {
        const proposal = await db.proposal.findFirst({
            where: { id: row.referral.proposalId, venueId },
            select: {
                type: true,
                basePrice: true,
                extraHourPrice: true,
                extraHoursQty: true,
                discountPercent: true,
            },
        });
        let observed: bigint | null = null;
        if (proposal) {
            try {
                observed = proposalBasisCents(proposal);
            } catch (error) {
                if (!(error instanceof PartnerMoneyError)) throw error;
            }
        }
        inspections.push({
            commissionId: row.id,
            proposalId: row.referral.proposalId,
            cycle: row.cycle,
            status: row.status,
            basisCents: row.basisCents,
            dueCents: row.dueCents,
            observedBasisCents: observed,
            divergent: observed === null || observed !== row.basisCents,
        });
    }
    return inspections;
}

async function commissionCount(db: CommissionDb, venueId: string, proposalId: string): Promise<number> {
    return db.partnerCommission.count({
        where: { venueId, referral: { proposalId } },
    });
}

async function activeCommission(db: CommissionDb, venueId: string, proposalId: string) {
    const referral = await db.referral.findUnique({
        where: { proposalId },
        select: { id: true, venueId: true, partnershipId: true },
    });
    if (!referral || referral.venueId !== venueId) return null;
    const active = await db.partnerCommission.findFirst({
        where: { referralId: referral.id, activeKey: { not: null } },
        select: { id: true, cycle: true, status: true, version: true, basisCents: true, dueCents: true, activeKey: true },
    });
    if (!active) return null;
    return { ...active, referralId: referral.id, partnershipId: referral.partnershipId };
}

function numberOr(value: unknown, fallback: number): number {
    return typeof value === "number" ? value : fallback;
}
