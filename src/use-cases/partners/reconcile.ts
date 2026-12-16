import { DateEventType, Prisma } from "@prisma/client";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import {
    PartnerMoneyError,
    commissionBasisCents,
    commissionCents,
} from "../../functions/partner-commission";
import { partnerWritesEnabled } from "../../functions/partner-activation";
import { minimizePartnerAudit } from "../../functions/partner-permissions";
import { recordSellerNotice } from "../sellers/seller-notice";
import { resolveSellerIncentiveRate, SellerRateDecision } from "../sellers/seller-incentives";

export const closingDateTypes: DateEventType[] = ["EVENT", "PRODUCTION", "BARTER", "OVERNIGHT"];

type AgendaDb = Prisma.TransactionClient;

type AgendaProposal = {
    type: string;
    basePrice: number;
    extraHourPrice: number;
    extraHoursQty: number;
    discountPercent: number;
};

type AgendaReferral = {
    id: string;
    venueId: string;
    partnershipId: string;
    rateBps: number;
};

type AgendaCommission = {
    id: string;
    cycle: number;
    status: "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW";
    version: number;
    activeKey: string | null;
};

export type AgendaReconcileResult = {
    cycle: number | null;
    status: "DUE" | "ZERO" | "PAID" | "VOID" | "REVIEW" | null;
};

export async function reconcileAgendaObligation(
    db: AgendaDb,
    input: { venueId: string; proposalId: string; rescheduled?: boolean },
): Promise<AgendaReconcileResult> {
    if (!partnerWritesEnabled()) return { cycle: null, status: null };

    await db.$queryRaw`SELECT id FROM proposal WHERE id = ${input.proposalId} AND venueId = ${input.venueId} FOR UPDATE`;
    const proposal = await db.proposal.findFirst({
        where: { id: input.proposalId, venueId: input.venueId },
        select: {
            type: true,
            basePrice: true,
            extraHourPrice: true,
            extraHoursQty: true,
            discountPercent: true,
            rentalCategoryId: true,
        },
    });
    if (!proposal) return { cycle: null, status: null };

    const referral = await db.referral.findUnique({
        where: { proposalId: input.proposalId },
        select: { id: true, venueId: true, partnershipId: true, rateBps: true, sellerIncentives: true },
    });
    if (!referral || referral.venueId !== input.venueId) return { cycle: null, status: null };

    const reservation = await db.dateEvent.findFirst({
        where: { venueId: input.venueId, proposalId: input.proposalId, type: { in: closingDateTypes } },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        select: { startDate: true, endDate: true },
    });
    const active = await db.partnerCommission.findFirst({
        where: { referralId: referral.id, activeKey: { not: null } },
        select: {
            id: true, cycle: true, status: true, version: true, activeKey: true, closedAt: true,
            rateBps: true, incentiveVersionId: true, rentalCategoryId: true,
        },
    });

    if (!reservation) {
        if (active) await voidUnpaid(db, input.venueId, referral, active);
        const current = await db.partnerCommission.findFirst({
            where: { referralId: referral.id, activeKey: { not: null } },
            select: { cycle: true, status: true },
        });
        return { cycle: current?.cycle ?? null, status: current?.status ?? null };
    }

    const decide = (at: Date) => resolveSellerIncentiveRate(
        db, { venueId: input.venueId, partnershipId: referral.partnershipId },
        referral.rateBps, proposal.rentalCategoryId, reservation, at,
    );
    if (active) {
        if (referral.sellerIncentives && input.rescheduled && active.status !== "REVIEW") {
            const next = await decide(active.closedAt);
            if (next.rateBps !== active.rateBps || next.rentalCategoryId !== active.rentalCategoryId
                || (next.incentiveVersionId ?? null) !== active.incentiveVersionId) {
                await reviewCommission(db, input.venueId, referral, active, "remarcação alterou a regra da comissão");
                return { cycle: active.cycle, status: "REVIEW" };
            }
        }
        return { cycle: active.cycle, status: active.status };
    }
    const confirmedAt = new Date();
    const decision = referral.sellerIncentives ? await decide(confirmedAt) : undefined;
    return openCycle(db, input.venueId, proposal, referral, confirmedAt, decision);
}

async function reviewCommission(db: AgendaDb, venueId: string, referral: AgendaReferral, active: AgendaCommission, reason: string) {
    if (active.status === "REVIEW") return;
    const marked = await db.partnerCommission.updateMany({
        where: { id: active.id, version: active.version, activeKey: referral.id },
        data: { status: "REVIEW", version: { increment: 1 } },
    });
    if (marked.count !== 1) throw new HttpConflictError("Obrigação");
    await db.partnerAudit.create({
        data: {
            venueId, partnershipId: referral.partnershipId, commissionId: active.id,
            action: "commission.review", systemOrigin: true,
            after: minimizePartnerAudit({ cycle: active.cycle, status: "REVIEW", reason }) as Prisma.InputJsonValue,
        },
    });
    await recordSellerNotice(db, {
        partnershipId: referral.partnershipId, venueId, kind: "COMMISSION_REVIEW",
        sourceKey: `review:${active.id}:${active.version}`,
    });
}

async function voidUnpaid(
    db: AgendaDb,
    venueId: string,
    referral: AgendaReferral,
    active: AgendaCommission,
): Promise<void> {
    const movements = await db.partnerMovement.findMany({
        where: { commissionId: active.id },
        select: { kind: true, amountCents: true },
    });
    const net = movements.reduce((sum, line) => sum + (line.kind === "PAY" ? line.amountCents : -line.amountCents), 0n);
    if (active.status === "PAID" || active.status === "REVIEW" || net !== 0n) {
        await reviewCommission(db, venueId, referral, active, "reabertura paga");
        return;
    }
    if (active.status !== "DUE" && active.status !== "ZERO") return;

    const voided = await db.partnerCommission.updateMany({
        where: { id: active.id, version: active.version, status: { in: ["DUE", "ZERO"] }, activeKey: referral.id },
        data: { status: "VOID", endedAt: new Date(), activeKey: null, version: { increment: 1 } },
    });
    if (voided.count !== 1) throw new HttpConflictError("Obrigação");
    await db.partnerAudit.create({
        data: {
            venueId,
            partnershipId: referral.partnershipId,
            commissionId: active.id,
            action: "commission.voided",
            systemOrigin: true,
            after: minimizePartnerAudit({ cycle: active.cycle, status: "VOID" }) as Prisma.InputJsonValue,
        },
    });
}

async function openCycle(
    db: AgendaDb,
    venueId: string,
    proposal: AgendaProposal,
    referral: AgendaReferral,
    confirmedAt: Date,
    decision?: SellerRateDecision,
): Promise<AgendaReconcileResult> {
    const previous = await db.partnerCommission.findFirst({
        where: { referralId: referral.id },
        orderBy: { cycle: "desc" },
        select: { cycle: true },
    });
    const cycle = (previous?.cycle ?? 0) + 1;
    const rateBps = decision?.rateBps ?? referral.rateBps;
    let basisCents: bigint;
    let dueCents: bigint;
    try {
        basisCents = proposalBasisCents(proposal);
        dueCents = commissionCents(basisCents, rateBps);
    } catch (error) {
        if (error instanceof PartnerMoneyError) {
            throw new HttpBadRequestError("A base da comissão não pôde ser apurada.");
        }
        throw error;
    }

    const status = dueCents === 0n ? "ZERO" : "DUE";
    try {
        const created = await db.partnerCommission.create({
            data: {
                venueId,
                referralId: referral.id,
                cycle,
                basisCents,
                ...decision,
                rateBps,
                dueCents,
                status,
                closedAt: confirmedAt,
                activeKey: referral.id,
            },
            select: { id: true, cycle: true, status: true },
        });
        await db.partnerAudit.create({
            data: {
                venueId,
                partnershipId: referral.partnershipId,
                commissionId: created.id,
                action: "commission.opened",
                systemOrigin: true,
                after: minimizePartnerAudit({
                    cycle,
                    status,
                    basisCents: basisCents.toString(),
                    rateBps,
                    dueCents: dueCents.toString(),
                }) as Prisma.InputJsonValue,
            },
        });
        if (created.status === "DUE") {
            await recordSellerNotice(db, {
                partnershipId: referral.partnershipId,
                venueId,
                kind: "COMMISSION_DUE",
                sourceKey: `commission:${created.id}:due`,
            });
        }
        return { cycle: created.cycle, status: created.status };
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            throw new HttpConflictError("Obrigação");
        }
        throw error;
    }
}

export function proposalBasisCents(proposal: AgendaProposal): bigint {
    if (!Number.isInteger(proposal.extraHoursQty) || proposal.extraHoursQty < 0) {
        throw new PartnerMoneyError("INVALID");
    }
    const extraAmount = proposal.extraHoursQty === 0 ? 0 : proposal.extraHourPrice * proposal.extraHoursQty;
    return commissionBasisCents({
        location: persistedDecimal(proposal.basePrice),
        extraHour: persistedDecimal(extraAmount),
        discountPercent: persistedPercent(proposal.discountPercent),
        barter: proposal.type === "BARTER",
    });
}

function persistedDecimal(value: number): string {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new PartnerMoneyError("INVALID");
    const [whole, frac = ""] = value.toFixed(8).split(".");
    const trimmed = frac.replace(/0+$/, "");
    return trimmed ? `${whole}.${trimmed}` : whole;
}

function persistedPercent(value: number): string {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new PartnerMoneyError("INVALID");
    return value.toFixed(2);
}
