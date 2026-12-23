import { Prisma } from "@prisma/client";
import { lockProposalAuditSnapshot, proposalAuditRequested, recordProposalAudit, writeProposalAudit } from "../venue-audit/proposal-audit";
import { z } from "zod";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { applyProposalDiscount } from "../../functions/proposal-discount";
import { proposalPublicLookup } from "../../functions/proposal-public-key";
import { quoteServiceLines, storedServiceAddOns, storedServiceAttendance } from "../../functions/quote-service-lines";
import { PrismaServiceRepository } from "../../repositories/in-prisma/service-in-prisma-repository";
import { PrismaUserVenuePermissionRepository } from "../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { PrismaVenueRepository } from "../../repositories/in-prisma/venue-in-prisma-repository";
import prisma from "../../services/prisma-client";
import { protectClosedCommission } from "../partners/protect";
import { serviceAddOnsSchema, serviceAttendanceSchema, serviceGalleriesSchema, serviceMenusSchema } from "../../zod/proposal/service-composition-schema";
import { proposalServiceComposition, publicServiceComposition } from "../../functions/service-menu";
import { EDIT_PROPOSAL_DENIAL, ProposalQuoteAuthorizer } from "./proposal-quote-authorizer";

export const serviceRevisionInput = z.object({
    expectedUpdatedAt: z.string().datetime(),
    serviceMenus: serviceMenusSchema.optional(),
    serviceGalleries: serviceGalleriesSchema.optional(),
    serviceAddOns: serviceAddOnsSchema.optional(),
    serviceAttendance: serviceAttendanceSchema.optional(),
});

async function loadProposal(key: string) {
    const lookup = proposalPublicLookup(key);
    const proposal = lookup && await prisma.proposal.findUnique({
        where: lookup.kind === "id" ? { id: lookup.id } : { publicCode: lookup.code },
        include: { proposalServices: { include: { service: true }, orderBy: { serviceId: "asc" } } },
    });
    if (!proposal) throw new HttpResourceNotFoundError("Orçamento");
    return proposal;
}

const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

function conflict(message: string): never {
    const error = new HttpConflictError(message);
    error.message = message;
    throw error;
}

export async function publishServiceRevision(proposalId: string, userId: string, input: z.infer<typeof serviceRevisionInput>) {
    const proposal = await loadProposal(proposalId);
    const authorizer = new ProposalQuoteAuthorizer(new PrismaVenueRepository(prisma), new PrismaUserVenuePermissionRepository(prisma));
    await authorizer.assert(userId, proposal.venueId, EDIT_PROPOSAL_DENIAL, ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
    if (Date.parse(input.expectedUpdatedAt) !== proposal.updatedAt.getTime()) {
        conflict("O orçamento mudou. Recarregue os dados antes de publicar.");
    }
    if (!proposal.approved || proposal.type === "BARTER") throw new HttpBadRequestError("Este orçamento não aceita revisão de serviços.");
    const current = proposal.proposalServices;
    if (!current.length || current.some((line) => line.unitPrice == null || line.amount == null || line.pricingType == null)) {
        throw new HttpBadRequestError("A revisão exige os valores gravados de todos os serviços contratados.");
    }
    const ids = current.map((line) => line.serviceId);
    if ([...Object.keys(input.serviceMenus ?? {}), ...Object.keys(input.serviceGalleries ?? {}),
        ...Object.keys(input.serviceAddOns ?? {})].some((id) => !ids.includes(id))) {
        throw new HttpBadRequestError("Revise os serviços deste orçamento.");
    }
    const repository = new PrismaServiceRepository(prisma);
    const byId = new Map(current.map((line) => [line.serviceId, line]));
    const serviceLines = quoteServiceLines({
        venueId: proposal.venueId, serviceIds: ids,
        services: current.map((line) => ({
            id: line.serviceId, venueId: proposal.venueId, price: line.unitPrice!, pricingType: line.pricingType!,
        })),
        guestNumber: proposal.guestNumber, startDate: proposal.startDate, endDate: proposal.endDate,
        courtesyByServiceId: Object.fromEntries(current.map((line) => [line.serviceId, line.courtesyQuantity])),
        hoursByServiceId: Object.fromEntries(current.flatMap((line) => line.pricingType === "PER_HOUR" ? [[line.serviceId, line.quantity!]] : [])),
        attendance: input.serviceAttendance ?? storedServiceAttendance(current),
        addOns: { ...storedServiceAddOns(current), ...input.serviceAddOns },
    }).map((line) => {
        const stored = byId.get(line.serviceId)!;
        return {
            ...line,
            negotiatedPrice: stored.negotiatedPrice,
            serviceName: stored.serviceName ?? stored.service.name,
            ...proposalServiceComposition(stored, undefined, input.serviceMenus?.[line.serviceId], input.serviceGalleries?.[line.serviceId]),
        };
    });
    const previousSubtotal = proposal.totalAmount + proposal.discountAmount;
    const serviceDifference = serviceLines.reduce((total, line) => total + line.amount - byId.get(line.serviceId)!.amount!, 0);
    const subtotal = Math.round((previousSubtotal + serviceDifference) * 100) / 100;
    if (subtotal < 0) throw new HttpBadRequestError("A revisão produziria um subtotal negativo.");
    const discount = applyProposalDiscount(subtotal, proposal.discountPercent);
    const baseUpdatedAt = new Date(Math.max(Date.now(), proposal.updatedAt.getTime() + 1));
    const revision = await prisma.$transaction(async (tx) => {
        const claimed = await tx.proposal.updateMany({
            where: { id: proposal.id, approved: true, updatedAt: proposal.updatedAt },
            data: { updatedAt: baseUpdatedAt },
        });
        if (!claimed.count) conflict("O orçamento mudou enquanto você preparava a revisão.");
        for (const gallery of Object.values(input.serviceGalleries ?? {})) {
            await repository.assertGallery(proposal.venueId, gallery, proposal.id, tx);
        }
        const saved = await tx.proposalServiceRevision.create({
            data: {
                proposalId: proposal.id,
                baseUpdatedAt,
                createdBy: userId,
                previous: asJson({
                    totalAmount: proposal.totalAmount,
                    serviceLines: current.map(({ service, serviceName, serviceId, pricingType, unitPrice, quantity,
                        courtesyQuantity, halfQuantity, manualAttendance, amount, menu, gallery, addOns }) => ({
                        serviceName: serviceName ?? service.name, serviceId, pricingType, unitPrice, quantity,
                        courtesyQuantity, halfQuantity, manualAttendance, amount, menu, gallery, addOns,
                    })),
                }),
                next: asJson({ ...discount, serviceLines }),
            },
        });
        await writeProposalAudit(tx, proposal, "SERVICE_REVISION_PUBLISHED", [
            { field: "revisionId", before: null, after: saved.id },
            { field: "totalAmountCents", before: Math.round(proposal.totalAmount * 100), after: Math.round(discount.totalAmount * 100) },
        ], "COMMERCIAL");
        return saved;
    });
    return { id: revision.id, updatedAt: baseUpdatedAt.toISOString() };
}

export async function readServiceRevision(key: string, id: string) {
    const proposal = await loadProposal(key);
    const revision = await prisma.proposalServiceRevision.findFirst({ where: { id, proposalId: proposal.id } });
    if (!revision) throw new HttpResourceNotFoundError("Revisão");
    const latest = await prisma.proposalServiceRevision.findFirst({
        where: { proposalId: proposal.id }, orderBy: { baseUpdatedAt: "desc" }, select: { id: true },
    });
    type RevisionDetails = { totalAmount: number; serviceLines: Array<Record<string, unknown>> };
    const project = (snapshot: RevisionDetails) => ({
        totalAmount: snapshot.totalAmount,
        serviceLines: (snapshot.serviceLines ?? []).map(({ negotiatedPrice, menu, gallery, ...line }) => ({
            ...line, ...publicServiceComposition(menu, gallery),
        })),
    });
    return {
        venueId: proposal.venueId,
        previous: project(revision.previous as unknown as RevisionDetails),
        next: project(revision.next as unknown as RevisionDetails),
        acceptedAt: revision.acceptedAt,
        active: latest?.id === id && proposal.updatedAt.getTime() === revision.baseUpdatedAt.getTime(),
    };
}

export async function acceptServiceRevision(key: string, id: string) {
    const proposal = await loadProposal(key);
    await prisma.$transaction(async (tx) => {
        const before = proposalAuditRequested() ? await lockProposalAuditSnapshot(tx, proposal.id) : null;
        const revision = await tx.proposalServiceRevision.findFirst({ where: { id, proposalId: proposal.id } });
        if (!revision) throw new HttpResourceNotFoundError("Revisão");
        if (revision.acceptedAt) return;
        const latest = await tx.proposalServiceRevision.findFirst({
            where: { proposalId: proposal.id }, orderBy: { baseUpdatedAt: "desc" }, select: { id: true },
        });
        if (latest?.id !== id) conflict("Use a revisão mais recente.");
        const next = revision.next as unknown as {
            totalAmount: number; discountAmount: number; discountPercent: number;
            serviceLines: Prisma.ProposalServiceUncheckedCreateWithoutProposalInput[];
        };
        const claimed = await tx.proposal.updateMany({
            where: { id: proposal.id, approved: true, updatedAt: revision.baseUpdatedAt },
            data: { totalAmount: next.totalAmount, discountAmount: next.discountAmount, discountPercent: next.discountPercent },
        });
        if (!claimed.count) conflict("O orçamento mudou. Peça uma nova revisão ao espaço.");
        await protectClosedCommission(tx, proposal.id, {
            servicesChanged: true,
            totalAmount: next.totalAmount,
            discountPercent: next.discountPercent,
            discountAmount: next.discountAmount,
        });
        const saved = await tx.proposal.update({
            where: { id: proposal.id },
            data: {
                proposalServices: { deleteMany: {}, create: next.serviceLines },
                histories: { create: { action: "Cliente aprovou uma revisão dos serviços contratados." } },
            },
        });
        await tx.proposalServiceRevision.update({ where: { id }, data: { acceptedAt: new Date() } });
        if (before) await recordProposalAudit(tx, "PROPOSAL_UPDATED", saved, before, [
            { field: "revisionId", before: null, after: id },
        ]);
    });
}
