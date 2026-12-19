import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma, Proposal } from "@prisma/client";
import type { RequestHandler } from "express";
import { readOptionalUserId } from "../../middleware/ensureAuthenticate";
import type { AuthenticatedRequest } from "../../types/authenticated-request";
import { appendVenueAudit, type AuditChange, venueAuditEnabled } from "./store";

type AuditContext = { actorId?: string; origin: "PANEL" | "PUBLIC_LINK" };
const context = new AsyncLocalStorage<AuditContext>();

function bindAuditContext(origin?: AuditContext["origin"]): RequestHandler {
    return (req, _res, next) => {
        if (!process.env.VENUE_AUDIT_SPACE_IDS?.trim()) return next();
        const actorId = (req as Partial<AuthenticatedRequest>).user?.id ?? readOptionalUserId(req) ?? undefined;
        context.run({ actorId, origin: origin ?? (actorId ? "PANEL" : "PUBLIC_LINK") }, next);
    };
}

export const proposalAuditContext = bindAuditContext();
export const publicProposalAuditContext = bindAuditContext("PUBLIC_LINK");

export function proposalAuditRequested(): boolean {
    return context.getStore() !== undefined && Boolean(process.env.VENUE_AUDIT_SPACE_IDS?.trim());
}

export function auditRequestActorId(): string | undefined {
    return context.getStore()?.actorId;
}

export async function recordCommercialDenial(
    db: Prisma.TransactionClient, venueId: string, actorId: string, reason: "DISCOUNT" | "COURTESY",
) {
    if (!proposalAuditRequested() || !venueAuditEnabled(venueId)) return;
    try {
        await db.venueAuditEvent.create({
            data: {
                venueId, actorId, resourceType: "VENUE", resourceId: venueId, category: "COMMERCIAL",
                origin: "PANEL", result: "DENIED",
                action: reason === "DISCOUNT" ? "DISCOUNT_DENIED" : "COURTESY_DENIED",
                changes: [{ field: "reason", before: null, after: "Permissão insuficiente" }],
            },
        });
    } catch (error) {
        console.error("Falha ao auditar uma tentativa comercial negada", error instanceof Error ? error.name : "UnknownError");
    }
}

const serviceSelect = {
    serviceId: true,
    pricingType: true,
    quantity: true,
    halfQuantity: true,
    courtesyQuantity: true,
    unitPrice: true,
    amount: true,
    negotiatedPrice: true,
} satisfies Prisma.ProposalServiceSelect;

async function snapshot(db: Prisma.TransactionClient, proposal: Proposal) {
    const services = await db.proposalService.findMany({
        where: { proposalId: proposal.id },
        orderBy: { serviceId: "asc" },
        select: serviceSelect,
    });
    const cents = (value: number | null) => value === null ? null : Math.round(value * 100);
    return {
        type: proposal.type,
        eventCategory: proposal.eventCategory,
        rentalCategoryId: proposal.rentalCategoryId,
        trafficSource: proposal.trafficSource,
        guestNumber: proposal.guestNumber,
        startDate: proposal.startDate.toISOString(),
        endDate: proposal.endDate.toISOString(),
        approved: proposal.approved,
        basePriceCents: cents(proposal.basePrice),
        totalAmountCents: cents(proposal.totalAmount),
        discountBaseCents: Math.round((proposal.totalAmount + proposal.discountAmount) * 100),
        discountPercent: proposal.discountPercent,
        discountAmountCents: cents(proposal.discountAmount),
        exemptGuestCount: proposal.exemptGuestCount,
        halfGuestCount: proposal.halfGuestCount,
        extraHoursQty: proposal.extraHoursQty,
        extraHourCourtesyQuantity: proposal.extraHourCourtesyQuantity,
        extraHourPriceCents: cents(proposal.extraHourPrice),
        negotiatedExtraHourPriceCents: proposal.extraHourPriceCents,
        services: services.map(({ amount, unitPrice, ...line }) => ({
            ...line, amountCents: cents(amount), unitPriceCents: cents(unitPrice),
        })),
    } satisfies Record<string, Prisma.InputJsonValue | null>;
}

type ProposalSnapshot = Awaited<ReturnType<typeof snapshot>>;
const administrativeFields = new Set(["type", "eventCategory", "rentalCategoryId", "trafficSource",
    "guestNumber", "startDate", "endDate", "approved"]);

export async function lockProposalAuditSnapshot(db: Prisma.TransactionClient, proposalId: string) {
    const rows = await db.$queryRaw<Array<{ venueId: string }>>`
        SELECT venueId FROM proposal WHERE id = ${proposalId} FOR UPDATE
    `;
    if (!rows[0] || !venueAuditEnabled(rows[0].venueId)) return null;
    const proposal = await db.proposal.findUniqueOrThrow({ where: { id: proposalId } });
    return snapshot(db, proposal);
}

export async function recordProposalAudit(
    db: Prisma.TransactionClient,
    action: "PROPOSAL_CREATED" | "PROPOSAL_UPDATED" | "PROPOSAL_DELETED",
    proposal: Proposal | null,
    before: ProposalSnapshot | null,
    milestones: AuditChange[] = [],
) {
    const actor = context.getStore();
    if (!actor || !proposal || !venueAuditEnabled(proposal.venueId)) return;
    const after = action === "PROPOSAL_DELETED" ? null : await snapshot(db, proposal);
    const state = after ?? before;
    if (!state) return;
    const fields = Object.keys(state) as Array<keyof ProposalSnapshot>;
    const changes = [...milestones, ...fields.flatMap((field) => {
        const previous = before?.[field] ?? null;
        const current = after?.[field] ?? null;
        return JSON.stringify(previous) === JSON.stringify(current)
            ? [] : [{ field, before: previous, after: current }];
    })];
    if (!changes.length) return;
    await writeProposalAudit(db, proposal, action, changes,
        changes.some(({ field }) => !administrativeFields.has(field)) ? "COMMERCIAL" : "PROPOSALS");
}

export async function writeProposalAudit(
    db: Prisma.TransactionClient,
    proposal: Pick<Proposal, "id" | "venueId">,
    action: string,
    changes: AuditChange[],
    category = "PROPOSALS",
) {
    const actor = context.getStore();
    if (!actor) return;
    await appendVenueAudit(db, {
        venueId: proposal.venueId,
        category,
        action,
        actorId: actor.actorId,
        origin: actor.origin,
        resourceType: "PROPOSAL",
        resourceId: proposal.id,
        changes,
    });
}
