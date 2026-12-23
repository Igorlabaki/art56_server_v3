import { createHash, randomUUID } from "node:crypto";
import { reconcilePendingReview } from "../event-reviews/workflow";
import { Prisma, Proposal } from "@prisma/client";
import { lockProposalAuditSnapshot, proposalAuditRequested, recordProposalAudit, writeProposalAudit } from "../venue-audit/proposal-audit";
import { venueAuditEnabled } from "../venue-audit/store";
import { z } from "zod";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { proposalPublicLookup } from "../../functions/proposal-public-key";
import { resolveProposalPeriod } from "../../functions/proposal-period";
import { calcEventDuration } from "../../functions/calc-event-duration";
import { applyProposalDiscount, discountPercentValue } from "../../functions/proposal-discount";
import { quoteServiceLines, storedNegotiatedPrices, storedServiceAddOns, storedServiceAttendance } from "../../functions/quote-service-lines";
import { formatWallClockTime, isPastEventDay, PAST_EVENT_DAY_MESSAGE, wallClockDateIsoFromDate } from "../../functions/wall-clock-datetime";
import { PrismaUserVenuePermissionRepository } from "../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { PrismaVenueRepository } from "../../repositories/in-prisma/venue-in-prisma-repository";
import { PrismaServiceRepository } from "../../repositories/in-prisma/service-in-prisma-repository";
import prisma from "../../services/prisma-client";
import { protectClosedCommission } from "../partners/protect";
import { quoteProposalBodySchema } from "../../zod/proposal/quote-proposal-schema";
import { serviceGallerySchema, serviceMenuSchema } from "../../zod/services/service-menu-schema";
import { identifyMenu, proposalServiceComposition, publicServiceComposition, readGallery, readMenu } from "../../functions/service-menu";
import { serviceGalleriesSchema } from "../../zod/proposal/service-composition-schema";
import { updateProposalPerPersonRequestParams } from "../../zod/proposal/update-proposal-per-person-params-schema";
import { EDIT_PROPOSAL_DENIAL, ProposalQuoteAuthorizer } from "./proposal-quote-authorizer";
import { createQuoteProposalUseCase } from "./quote-proposal/factory-quote-proposal";
import type { ProposalQuote } from "./quote-proposal/use-case-quote-proposal";

const priceOption = quoteProposalBodySchema.omit({ venueId: true, type: true, rentalCategoryId: true }).extend({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(100),
    discountPercent: z.number().min(0).max(100).optional(),
    manualSubtotalCents: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    manualReviewRequired: z.boolean().optional(),
    serviceMenus: z.record(serviceMenuSchema).optional(),
    serviceGalleries: serviceGalleriesSchema.optional(),
});

const draftOption = priceOption.extend({
    name: z.string().max(100),
    date: z.string().max(10).optional(),
    startDay: z.string().max(10).optional(),
    endDay: z.string().max(10).optional(),
    startHour: z.string().max(5),
    endHour: z.string().max(5),
    guestNumber: z.number().finite(),
    discountPercent: z.number().optional(),
    exemptGuestCount: z.number().finite().optional(),
    halfGuestCount: z.number().finite().optional(),
    extraHourCourtesyQuantity: z.number().finite().optional(),
    serviceHours: z.array(z.object({ serviceId: z.string(), hours: z.number().finite() })).max(100).default([]),
    serviceCourtesy: z.array(z.object({ serviceId: z.string(), quantity: z.number().finite() })).max(100).optional(),
    invalidPrices: z.array(z.string().max(100)).max(101).optional(),
});

const options = z.array(draftOption).min(1).superRefine((rows, context) => {
    if (new Set(rows.map((row) => row.id)).size !== rows.length) {
        context.addIssue({ code: "custom", message: "Existem opções duplicadas neste orçamento." });
    }
});

export const saveProposalOptions = z.object({
    revision: z.number().int().nonnegative(),
    options,
    publish: z.boolean().default(false),
    review: z.boolean().optional(),
    reviewKey: z.string().optional(),
    reopen: z.boolean().default(false),
});

export const proposalGeneralDetails = updateProposalPerPersonRequestParams.shape.data.pick({
    completeClientName: true, completeCompanyName: true, email: true, whatsapp: true,
    description: true, knowsVenue: true, eventCategory: true, trafficSource: true,
    rentalCategoryId: true,
}).extend({
    completeClientName: z.string().trim().min(1),
    whatsapp: z.string().trim().min(1),
}).strict();

const optionSelection = z.object({
    revision: z.number().int().positive(),
    optionId: z.string().uuid(),
});
const adjustment = z.object({
    startDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    startHour: z.string().regex(/^\d{2}:\d{2}$/),
    endHour: z.string().regex(/^\d{2}:\d{2}$/),
    guestNumber: z.number().int().positive(),
    serviceIds: z.array(z.string()).max(100).optional(),
    serviceHours: quoteProposalBodySchema.shape.serviceHours.optional(),
});
export const quoteOptionAdjustment = optionSelection.extend({ adjustment: adjustment.optional() });
export const chooseProposalOption = optionSelection.extend({
    reviewedAdjustment: z.object({ input: adjustment, key: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
});

type OptionInput = z.infer<typeof draftOption>;
type Snapshot = {
    input: OptionInput;
    startDate: string;
    endDate: string;
    quote: ProposalQuote;
    discountPercent: number;
    discountAmount: number;
    totalAmount: number;
    services: (NonNullable<ProposalQuote["serviceLines"]>[number] & {
        name: string; imageUrl?: string | null; description?: string | null;
    })[];
};

function auditOptionInputs(inputs: readonly OptionInput[]) {
    return inputs.map((input) => ({
        optionId: input.id,
        guestNumber: input.guestNumber,
        exemptGuestCount: input.exemptGuestCount ?? 0,
        halfGuestCount: input.halfGuestCount ?? 0,
        extraHourCourtesyQuantity: input.extraHourCourtesyQuantity ?? 0,
        negotiatedExtraHourPriceCents: input.extraHourPriceCents ?? null,
        discountPercent: input.discountPercent ?? 0,
        manualSubtotalCents: input.manualSubtotalCents ?? null,
    }));
}

function auditOptionPrices(snapshots: readonly Snapshot[]) {
    return snapshots.map((entry) => ({
        ...auditOptionInputs([entry.input])[0],
        discountAmountCents: Math.round(entry.discountAmount * 100),
        totalAmountCents: Math.round(entry.totalAmount * 100),
    }));
}

const authorizer = new ProposalQuoteAuthorizer(
    new PrismaVenueRepository(prisma),
    new PrismaUserVenuePermissionRepository(prisma),
);
const quoteUseCase = createQuoteProposalUseCase();

const publicOption = ({ input, startDate, endDate, quote, discountPercent, discountAmount, totalAmount, services }: Snapshot) => ({
    id: input.id,
    name: input.name,
    startDate,
    endDate,
    guestNumber: input.guestNumber,
    exemptGuestCount: input.exemptGuestCount ?? 0,
    halfGuestCount: input.halfGuestCount ?? 0,
    extraHourCourtesyQuantity: input.extraHourCourtesyQuantity ?? 0,
    basePrice: quote.basePrice,
    extraHoursQty: quote.extraHoursQty,
    extraHourPrice: quote.extraHourPrice,
    minimumApplied: quote.minimumApplied,
    ...(quote.rentalPricing ? { rentalPricing: quote.rentalPricing } : {}),
    discountAmount,
    discountPercent,
    totalAmount,
    services: services.map(({ serviceId, name, pricingType, unitPrice, quantity, courtesyQuantity, halfQuantity, manualAttendance, amount, imageUrl, description, menu, addOns, gallery }) => ({
        serviceId, name, pricingType, unitPrice, quantity, courtesyQuantity, halfQuantity, manualAttendance, amount, imageUrl, description, addOns,
        ...publicServiceComposition(menu, gallery),
    })),
});

function conflict(message: string): never {
    const error = new HttpConflictError(message);
    error.message = message;
    throw error;
}

function digest(code: string) {
    return createHash("sha256").update(code).digest("hex");
}

async function editableProposal(id: string, userId?: string) {
    const proposal = await prisma.proposal.findUnique({
        where: { id },
        include: { optionSet: true, proposalServices: true, venue: { select: { hasOvernightStay: true } } },
    });
    if (!proposal) throw new HttpResourceNotFoundError("Orçamento");
    await authorizer.assert(userId, proposal.venueId, EDIT_PROPOSAL_DENIAL, ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
    return proposal;
}

export async function updateProposalGeneralDetails(id: string, userId: string | undefined, details: z.infer<typeof proposalGeneralDetails>) {
    const proposal = await editableProposal(id, userId);
    if (!proposal.optionSet) conflict("Este orçamento ainda não tem opções salvas.");
    const { eventCategory, rentalCategoryId, ...generalDetails } = details;
    if (rentalCategoryId && rentalCategoryId !== proposal.rentalCategoryId) {
        if (proposal.optionSet.publishedRevision) conflict("Crie outro orçamento para usar uma categoria diferente.");
        return prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM proposal WHERE id = ${id} FOR UPDATE`;
            const fresh = await tx.proposal.findUniqueOrThrow({ where: { id }, include: { optionSet: true } });
            if (!fresh.optionSet || fresh.optionSet.publishedRevision || +fresh.updatedAt !== +proposal.updatedAt) {
                conflict("O orçamento mudou. Recarregue antes de trocar a categoria.");
            }
            await assertOpen(tx, fresh);
            const category = await tx.venueRentalCategory.findFirst({ where: { id: rentalCategoryId, venueId: fresh.venueId, archivedAt: null } });
            if (!category) throw new HttpResourceNotFoundError("Categoria");
            const venue = await tx.venue.findUniqueOrThrow({ where: { id: fresh.venueId } });
            const linked = venue.legacyRentalCategoryId === category.id;
            const stay = linked ? venue.hasOvernightStay : category.stay;
            const unit = linked ? venue.pricingModel : category.unit;
            const draft = options.parse(fresh.optionSet.draft).map((entry) => {
                const { date, startDay, endDay, ...rest } = entry;
                return {
                    ...rest, ...(stay ? { startDay: startDay ?? date, endDay } : { date: date ?? startDay }),
                    exemptGuestCount: unit === "PER_PERSON" || unit === "PER_PERSON_HOUR" ? rest.exemptGuestCount : undefined,
                    halfGuestCount: unit === "PER_PERSON" || unit === "PER_PERSON_HOUR" ? rest.halfGuestCount : undefined,
                    extraHourCourtesyQuantity: linked ? rest.extraHourCourtesyQuantity : undefined,
                    extraHourPriceCents: linked ? rest.extraHourPriceCents : undefined,
                    manualReviewRequired: rest.manualSubtotalCents !== undefined ? true : undefined,
                };
            });
            await tx.proposalOptionSet.update({
                where: { proposalId: id, draftRevision: fresh.optionSet.draftRevision, publishedRevision: 0 },
                data: { draft: JSON.parse(JSON.stringify(draft)), draftRevision: { increment: 1 } },
            });
            await tx.proposal.update({
                where: { id, updatedAt: fresh.updatedAt },
                data: {
                    ...generalDetails, rentalCategoryId, type: category.proposalType,
                    eventCategory: category.proposalType === "EVENT" ? eventCategory ?? fresh.eventCategory : null,
                    histories: { create: { userId, action: "Categoria de locação do rascunho alterada." } },
                },
            });
            await reconcilePendingReview(tx, id, "RECIPIENT_CHANGED");
        });
    }
    await prisma.$transaction(async (tx) => {
        await tx.proposal.update({
            where: { id },
            data: { ...generalDetails, ...(proposal.type === "EVENT" && eventCategory !== undefined ? { eventCategory } : {}) },
        });
        await reconcilePendingReview(tx, id, "RECIPIENT_CHANGED");
    });
}

function initialOption(proposal: Awaited<ReturnType<typeof editableProposal>>): OptionInput {
    const startDay = wallClockDateIsoFromDate(proposal.startDate);
    const endDay = wallClockDateIsoFromDate(proposal.endDate);
    const pricing = proposal.rentalPricing;
    const stay = pricing && typeof pricing === "object" && !Array.isArray(pricing) && typeof pricing.stay === "boolean"
        ? pricing.stay : proposal.venue.hasOvernightStay || startDay !== endDay;
    return {
        id: randomUUID(),
        name: "Opção 1",
        ...(stay ? { startDay, endDay } : { date: startDay }),
        startHour: formatWallClockTime(proposal.startDate),
        endHour: formatWallClockTime(proposal.endDate),
        guestNumber: proposal.guestNumber,
        exemptGuestCount: proposal.exemptGuestCount,
        halfGuestCount: proposal.halfGuestCount,
        extraHourCourtesyQuantity: proposal.extraHourCourtesyQuantity,
        extraHourPriceCents: proposal.extraHourPriceCents,
        discountPercent: proposal.discountPercent,
        manualSubtotalCents: Math.round((proposal.totalAmount + proposal.discountAmount) * 100),
        serviceIds: proposal.proposalServices.map((line) => line.serviceId),
        serviceMenus: Object.fromEntries(proposal.proposalServices.flatMap((line) => {
            const menu = serviceMenuSchema.safeParse(line.menu);
            return menu.success ? [[line.serviceId, menu.data]] : [];
        })),
        serviceGalleries: Object.fromEntries(proposal.proposalServices.flatMap((line) => {
            const gallery = serviceGallerySchema.safeParse(line.gallery);
            return gallery.success ? [[line.serviceId, gallery.data]] : [];
        })),
        serviceHours: proposal.proposalServices.flatMap((line) =>
            line.pricingType === "PER_HOUR" && line.quantity != null ? [{ serviceId: line.serviceId, hours: line.quantity }] : []),
        serviceCourtesy: proposal.proposalServices.flatMap((line) => line.courtesyQuantity > 0
            ? [{ serviceId: line.serviceId, quantity: line.courtesyQuantity }] : []),
        negotiatedServicePrices: storedNegotiatedPrices(proposal.proposalServices),
        serviceAttendance: storedServiceAttendance(proposal.proposalServices),
        serviceAddOns: storedServiceAddOns(proposal.proposalServices),
    };
}

async function assertOpen(db: Prisma.TransactionClient, proposal: Pick<Proposal, "id" | "approved" | "paid" | "termsAccepted" | "amountPaid">) {
    const hasContract = await db.document.findFirst({
        where: { proposalId: proposal.id, title: { contains: "contrato" } },
        select: { id: true },
    });
    if (proposal.approved || proposal.paid || proposal.termsAccepted || (proposal.amountPaid ?? 0) > 0 || hasContract) {
        conflict("Este orçamento já tem fechamento iniciado. As opções publicadas estão protegidas.");
    }
}

async function snapshotOptions(proposal: Proposal, inputs: OptionInput[], userId?: string,
    publishedVenue?: Awaited<ReturnType<ProposalQuoteAuthorizer["assert"]>>, retainedServiceIds?: string[]) {
    const venue = await prisma.venue.findUniqueOrThrow({ where: { id: proposal.venueId }, select: { maxGuest: true } });
    const catalog = await prisma.service.findMany({
        where: { venueId: proposal.venueId },
        select: { id: true, name: true, rpaRequired: true, rpaMinPeople: true, imageUrl: true, description: true, menu: true, gallery: true, archivedAt: true },
    });
    const catalogById = new Map(catalog.map((service) => [service.id, service]));
    const snapshots: Snapshot[] = [];
    const issues: { optionId: string; field: string; message: string }[] = [];
    for (const input of inputs) {
        let field = "name";
        try {
            const valid = priceOption.safeParse(input);
            if (!valid.success) {
                field = String(valid.error.issues[0].path[0] ?? "name");
                throw new HttpBadRequestError("Confira o valor deste campo.");
            }
            field = "manualSubtotalCents";
            if (input.manualReviewRequired) throw new HttpBadRequestError("Confirme o valor negociado ou volte ao preço automático.");
            if (input.invalidPrices?.length) {
                field = input.invalidPrices[0] === "extra" ? "extraHourPriceCents" : "serviceIds";
                throw new HttpBadRequestError("Confira os preços negociados desta opção.");
            }
            field = "guestNumber";
            if (venue.maxGuest && input.guestNumber > venue.maxGuest) {
                throw new HttpBadRequestError(`A capacidade é de ${venue.maxGuest} convidados.`);
            }
            if ((input.exemptGuestCount ?? 0) + (input.halfGuestCount ?? 0) > input.guestNumber) {
                throw new HttpBadRequestError("Confira a quantidade de convidados isentos e meia-entrada.");
            }
            field = "serviceIds";
            const missing = catalog.find((service) => !service.archivedAt && service.rpaRequired && service.rpaMinPeople &&
                input.guestNumber >= service.rpaMinPeople && !input.serviceIds.includes(service.id));
            if (missing) throw new HttpBadRequestError(`Inclua o serviço obrigatório ${missing.name}.`);
            field = input.date === undefined ? "startDay" : "date";
            const { startDate, endDate } = resolveProposalPeriod(input);
            if (!(endDate > startDate)) throw new HttpBadRequestError("Confira o início e o fim do evento.");
            if (valid.data.serviceGalleries) {
                const repository = new PrismaServiceRepository(prisma);
                for (const gallery of Object.values(valid.data.serviceGalleries)) await repository.validateGallery(proposal.venueId, gallery, proposal.id);
            }
            field = input.manualSubtotalCents === undefined ? "serviceIds" : "manualSubtotalCents";
            const { data: quote } = await quoteUseCase.execute({
                ...valid.data, type: proposal.type, venueId: proposal.venueId, userId,
                rentalCategoryId: proposal.rentalCategoryId ?? undefined,
            }, true, true, publishedVenue, retainedServiceIds);
            const discount = applyProposalDiscount(quote.totalAmount, discountPercentValue(input.discountPercent));
            const services = (quote.serviceLines ?? []).map((line) => {
                const service = catalogById.get(line.serviceId);
                return {
                    ...line,
                    name: service?.name ?? "Serviço",
                    imageUrl: service?.imageUrl,
                    description: service?.description,
                    ...proposalServiceComposition(
                        undefined, service, valid.data.serviceMenus?.[line.serviceId], valid.data.serviceGalleries?.[line.serviceId], false,
                    ),
                };
            });
            snapshots.push({ input: valid.data, startDate: startDate.toISOString(), endDate: endDate.toISOString(), quote, services, ...discount });
        } catch (error) {
            if (!(error instanceof HttpBadRequestError)) throw error;
            issues.push({ optionId: input.id, field, message: error.message });
        }
    }
    return { snapshots, issues };
}

export async function readProposalOptionEditor(id: string, userId?: string) {
    const proposal = await editableProposal(id, userId);
    let initial: OptionInput[] = [];
    if (!proposal.optionSet) {
        const option = initialOption(proposal);
        const { manualSubtotalCents, ...automatic } = option;
        const result = await snapshotOptions(proposal, [automatic], userId);
        const priced = result.snapshots[0];
        initial = [priced && Math.round(priced.totalAmount * 100) === Math.round(proposal.totalAmount * 100)
            && Math.round(priced.quote.basePrice * 100) === Math.round(proposal.basePrice * 100)
            && priced.quote.extraHoursQty === proposal.extraHoursQty
            && (!priced.quote.extraHoursQty || priced.quote.extraHourPrice === proposal.extraHourPrice)
            ? automatic : option];
    }
    const saved = proposal.optionSet ? options.parse(proposal.optionSet.draft) : initial;
    const published = proposal.optionSet?.published as unknown as Snapshot[] | null | undefined;
    const matchesPublication = published && JSON.stringify(published.map((entry) => draftOption.parse(entry.input))) === JSON.stringify(saved);
    return {
        revision: proposal.optionSet?.draftRevision ?? 0,
        publishedRevision: proposal.optionSet?.publishedRevision ?? 0,
        selectedOptionId: proposal.optionSet?.selectedOptionId ?? null,
        options: saved,
        preview: matchesPublication ? published.map(publicOption) : undefined,
        hasUnpublishedChanges: !!published && !matchesPublication,
    };
}

export async function writeProposalOptionEditor(id: string, userId: string | undefined, request: z.infer<typeof saveProposalOptions>) {
    const proposal = await editableProposal(id, userId);
    if (proposal.type === "BARTER") throw new HttpBadRequestError("Permutas usam orçamento de opção única.");
    const previous = options.safeParse(proposal.optionSet?.draft);
    const previousById = new Map(previous.success ? previous.data.map((entry) => [entry.id, entry]) : []);
    const needsCatalog = new Set(request.options.flatMap((option) => option.serviceIds.filter((serviceId) => {
        const saved = previousById.get(option.id);
        return (option.serviceMenus?.[serviceId] ?? saved?.serviceMenus?.[serviceId]) === undefined ||
            (option.serviceGalleries?.[serviceId] ?? saved?.serviceGalleries?.[serviceId]) === undefined;
    })));
    const sources = needsCatalog.size ? await prisma.service.findMany({
        where: { venueId: proposal.venueId, id: { in: [...needsCatalog] } },
        select: { id: true, menu: true, gallery: true },
    }) : [];
    const byId = new Map(sources.map((service) => [service.id, service]));
    request = {
        ...request,
        options: request.options.map((option) => {
            if (!option.serviceIds.length) return option;
            const saved = previousById.get(option.id);
            const serviceMenus = Object.fromEntries(option.serviceIds.map((serviceId) => [
                serviceId, identifyMenu(option.serviceMenus?.[serviceId] ?? saved?.serviceMenus?.[serviceId] ??
                    readMenu(byId.get(serviceId)?.menu) ?? []),
            ]));
            const serviceGalleries = Object.fromEntries(option.serviceIds.map((serviceId) => [
                serviceId, option.serviceGalleries?.[serviceId] ?? saved?.serviceGalleries?.[serviceId] ??
                    readGallery(byId.get(serviceId)?.gallery) ?? [],
            ]));
            return { ...option, serviceMenus, serviceGalleries };
        }),
    };
    // Legacy panels expect a preview when saving. The new panel can explicitly save without pricing.
    const { snapshots, issues } = request.publish || request.review !== false
        ? await snapshotOptions(proposal, request.options, userId)
        : { snapshots: [], issues: [] };
    const reviewKey = snapshots.length && !issues.length ? digest(JSON.stringify(snapshots)) : undefined;
    if (request.publish && issues.length) {
        const first = issues[0];
        const option = request.options.find((entry) => entry.id === first.optionId);
        throw new HttpBadRequestError(`${option?.name || "Opção"}: ${first.message}`);
    }
    if (request.publish && request.reviewKey !== undefined && reviewKey !== request.reviewKey) {
        conflict("As condições mudaram desde a revisão. Gere a prévia novamente.");
    }
    const draft = JSON.parse(JSON.stringify(request.options)) as Prisma.InputJsonValue;
    return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM proposal WHERE id = ${id} FOR UPDATE`;
        const fresh = await tx.proposal.findUniqueOrThrow({ where: { id } });
        if (fresh.updatedAt.getTime() !== proposal.updatedAt.getTime()) {
            conflict("O orçamento mudou. Recarregue o editor antes de salvar.");
        }
        await assertOpen(tx, fresh);
        const state = await tx.proposalOptionSet.findUnique({ where: { proposalId: id } });
        if ((state?.draftRevision ?? 0) !== request.revision) conflict("Outro editor atualizou o rascunho. Recarregue a página.");
        if (request.publish && state?.selectedOptionId && !request.reopen) {
            conflict("Já existe uma escolha. Confirme a reabertura antes de publicar.");
        }
        const files = new PrismaServiceRepository(prisma);
        for (const option of request.options) {
            for (const gallery of Object.values(option.serviceGalleries ?? {})) {
                await files.assertGallery(proposal.venueId, gallery, id, tx);
            }
        }
        const publication = request.publish ? {
            published: JSON.parse(JSON.stringify(snapshots)) as Prisma.InputJsonValue,
            minAmount: snapshots.reduce((lowest, entry) => Math.min(lowest, entry.totalAmount), Infinity),
            maxAmount: snapshots.reduce((highest, entry) => Math.max(highest, entry.totalAmount), 0),
            publishedRevision: (state?.publishedRevision ?? 0) + 1,
            choiceDigest: null,
            selectedOptionId: null,
            selectedAt: null,
        } : {};
        const current = { draft, draftRevision: request.revision + 1, ...publication };
        if (state) {
            const changed = await tx.proposalOptionSet.updateMany({
                where: { proposalId: id, draftRevision: request.revision, selectedOptionId: state.selectedOptionId },
                data: current,
            });
            if (changed.count !== 1) conflict("O orçamento mudou. Recarregue a página.");
        } else {
            try {
                await tx.proposalOptionSet.create({ data: { proposalId: id, ...current } });
            } catch (error) {
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                    conflict("Outro editor salvou este orçamento. Recarregue a versão gravada.");
                }
                throw error;
            }
        }
        if (proposalAuditRequested() && venueAuditEnabled(fresh.venueId)) {
            const previousDraft = options.safeParse(state?.draft);
            await writeProposalAudit(tx, fresh, request.publish ? "OPTIONS_PUBLISHED" : "OPTIONS_SAVED", [
                { field: "draftRevision", before: state?.draftRevision ?? null, after: current.draftRevision },
                { field: "publishedRevision", before: state?.publishedRevision ?? null, after: publication.publishedRevision ?? state?.publishedRevision ?? null },
                { field: "optionAdjustments", before: previousDraft.success ? auditOptionInputs(previousDraft.data) : null, after: auditOptionInputs(request.options) },
                ...(request.publish ? [{ field: "optionPrices", before: null, after: auditOptionPrices(snapshots) }] : []),
            ], "COMMERCIAL");
        }
        return {
            revision: current.draftRevision,
            publishedRevision: publication.publishedRevision ?? state?.publishedRevision ?? 0,
            selectedOptionId: request.publish ? null : state?.selectedOptionId ?? null,
            options: request.options,
            preview: snapshots.map(publicOption),
            issues,
            reviewKey,
            hasUnpublishedChanges: !request.publish && Boolean(state?.publishedRevision),
        };
    });
}

export async function publishedProposal(reference: string) {
    const lookup = proposalPublicLookup(reference);
    if (!lookup) throw new HttpResourceNotFoundError("Orçamento");
    const proposal = await prisma.proposal.findUnique({
        where: lookup.kind === "id" ? { id: lookup.id } : { publicCode: lookup.code },
        include: { optionSet: true },
    });
    if (!proposal) throw new HttpResourceNotFoundError("Orçamento");
    return proposal;
}

export async function readPublicProposalOptions(reference: string) {
    const { id, optionSet } = await publishedProposal(reference);
    if (!optionSet?.published) return null;
    const snapshots = optionSet.published as unknown as Snapshot[];
    const acceptance = optionSet.selectedOptionId ? await prisma.proposalOptionAcceptance.findUnique({
        where: { proposalId_revision: { proposalId: id, revision: optionSet.publishedRevision } },
    }) : null;
    const serviceRevision = acceptance ? await prisma.proposalServiceRevision.findFirst({
        where: { proposalId: id, acceptedAt: { not: null } },
        orderBy: { acceptedAt: "desc" },
        select: { next: true },
    }) : null;
    const revised = serviceRevision?.next as unknown as {
        totalAmount: number; discountAmount: number; discountPercent: number;
        serviceLines: (Snapshot["services"][number] & { serviceName: string })[];
    } | undefined;
    return {
        revision: optionSet.publishedRevision,
        selectedOptionId: optionSet.selectedOptionId,
        options: snapshots.map((snapshot) => {
            if (acceptance?.optionId !== snapshot.input.id) return publicOption(snapshot);
            const accepted = acceptance.snapshot as unknown as Snapshot;
            return publicOption(revised ? {
                ...accepted,
                totalAmount: revised.totalAmount,
                discountAmount: revised.discountAmount,
                discountPercent: revised.discountPercent,
                services: revised.serviceLines.map((line) => {
                    const source = accepted.services.find((service) => service.serviceId === line.serviceId);
                    return { ...line, name: line.serviceName, imageUrl: source?.imageUrl, description: source?.description };
                }),
            } : accepted);
        }),
    };
}

async function adjustedSnapshot(proposal: Proposal, original: Snapshot, change: z.infer<typeof adjustment>) {
    const samePeriod = change.startDay === wallClockDateIsoFromDate(new Date(original.startDate))
        && change.endDay === wallClockDateIsoFromDate(new Date(original.endDate))
        && change.startHour === formatWallClockTime(new Date(original.startDate))
        && change.endHour === formatWallClockTime(new Date(original.endDate));
    const sameServices = !change.serviceIds || (
        [...new Set(change.serviceIds)].sort().join(",") === [...original.input.serviceIds].sort().join(",")
        && JSON.stringify([...(change.serviceHours ?? [])].sort((a, b) => a.serviceId.localeCompare(b.serviceId)))
            === JSON.stringify([...original.input.serviceHours].sort((a, b) => a.serviceId.localeCompare(b.serviceId)))
    );
    if (samePeriod && sameServices && change.guestNumber === original.input.guestNumber) return original;
    const nextMidnight = original.quote.rentalPricing?.unit === "PER_HOUR" && change.endHour === "00:00" &&
        Date.parse(change.endDay) - Date.parse(change.startDay) === 86_400_000;
    if (original.input.date !== undefined && change.startDay !== change.endDay && !nextMidnight) {
        throw new HttpBadRequestError("Informe início e fim no mesmo dia para esta opção.");
    }
    const catalog = await prisma.service.findMany({ where: { venueId: proposal.venueId }, orderBy: { id: "asc" } });
    const required = catalog.filter((s) => !s.archivedAt && s.rpaRequired && s.rpaMinPeople && change.guestNumber >= s.rpaMinPeople);
    const serviceIds = [...new Set([...(change.serviceIds ?? original.input.serviceIds), ...required.map((s) => s.id)])];
    const { date, startDay: _startDay, endDay: _endDay, ...stored } = original.input;
    const period = {
        ...(date !== undefined ? { date: change.startDay } : { startDay: change.startDay, endDay: change.endDay }),
        startHour: change.startHour, endHour: change.endHour,
    };
    const { startDate, endDate } = resolveProposalPeriod(period);
    const duration = calcEventDuration(startDate, endDate);
    const chosenHours = new Map((change.serviceHours ?? original.input.serviceHours).map((line) => [line.serviceId, line.hours]));
    const serviceHours = catalog.filter((service) => service.pricingType === "PER_HOUR" && serviceIds.includes(service.id))
        .map((service) => ({
            serviceId: service.id,
            hours: Math.min(chosenHours.get(service.id) ?? duration, duration),
        }));
    const input = {
        ...stored,
        ...period,
        guestNumber: change.guestNumber,
        serviceIds, serviceHours,
        serviceCourtesy: original.input.serviceCourtesy?.filter((line) => serviceIds.includes(line.serviceId)),
        serviceAttendance: original.input.serviceAttendance?.filter((line) => serviceIds.includes(line.serviceId)),
        serviceMenus: Object.fromEntries(original.services.flatMap((line) =>
            serviceIds.includes(line.serviceId) ? [[line.serviceId, line.menu ?? []]] : [])),
        serviceGalleries: Object.fromEntries(original.services.flatMap((line) =>
            serviceIds.includes(line.serviceId) ? [[line.serviceId, line.gallery ?? []]] : [])),
        negotiatedServicePrices: original.input.negotiatedServicePrices?.filter((line) => serviceIds.includes(line.serviceId)),
        discountPercent: 0,
    };
    const venue = await prisma.venue.findUnique({
        where: { id: proposal.venueId },
        select: {
            id: true, pricingModel: true, pricePerPerson: true, pricePerPersonHour: true,
            pricePerDay: true, pricePerPersonDay: true, standardEventDuration: true, minimumPrice: true,
            minimumPricePeriods: { where: { rentalCategoryId: null } },
            seasonalFee: { where: { rentalCategoryId: null } },
            hasOvernightStay: true, minimumNights: true, legacyRentalCategoryId: true, maxGuest: true,
        },
    });
    if (!venue) throw new HttpResourceNotFoundError("Espaço");
    if ((original.quote.rentalPricing?.stay ?? venue.hasOvernightStay) && venue.minimumNights &&
        (Date.parse(change.endDay) - Date.parse(change.startDay)) / 86_400_000 < venue.minimumNights) {
        throw new HttpBadRequestError(`O espaço exige no mínimo ${venue.minimumNights} noite(s).`);
    }
    const { snapshots, issues } = await snapshotOptions(proposal, [input], undefined, venue, original.input.serviceIds);
    if (!snapshots[0]) throw new HttpBadRequestError(issues[0]?.message ?? "Não foi possível calcular este ajuste.");
    return snapshots[0];
}

function assertClientDays(days: string[], now = new Date()) {
    if (days.some((day) => isPastEventDay(day, now))) throw new HttpBadRequestError(PAST_EVENT_DAY_MESSAGE);
}

export async function previewPublicOptionAdjustment(reference: string, request: z.infer<typeof quoteOptionAdjustment>, now = new Date()) {
    if (request.adjustment) assertClientDays([request.adjustment.startDay, request.adjustment.endDay], now);
    const proposal = await publishedProposal(reference);
    const state = proposal.optionSet;
    if (!state?.published || state.publishedRevision !== request.revision || state.selectedOptionId) {
        conflict("Atualize a página para conferir as opções disponíveis.");
    }
    await assertOpen(prisma, proposal);
    const original = (state.published as unknown as Snapshot[]).find((row) => row.input.id === request.optionId);
    if (!original) throw new HttpResourceNotFoundError("Opção");
    const snapshot = request.adjustment ? await adjustedSnapshot(proposal, original, request.adjustment) : original;
    const catalog = await prisma.service.findMany({
        where: { venueId: proposal.venueId, OR: [{ archivedAt: null }, { id: { in: snapshot.input.serviceIds } }] },
        orderBy: [{ pricingType: "asc" }, { name: "asc" }],
    });
    const estimatedServices = quoteServiceLines({
        venueId: proposal.venueId, serviceIds: catalog.map((service) => service.id), services: catalog,
        guestNumber: snapshot.input.guestNumber, startDate: new Date(snapshot.startDate), endDate: new Date(snapshot.endDate),
    });
    return {
        option: publicOption(snapshot),
        key: request.adjustment ? digest(JSON.stringify(snapshot)) : undefined,
        services: catalog.map((service) => {
            const saved = snapshot.services.find((line) => line.serviceId === service.id);
            return {
                id: service.id, name: service.name, amount: saved?.amount ?? estimatedServices.find((line) => line.serviceId === service.id)?.amount ?? 0,
                hourly: service.pricingType === "PER_HOUR",
                hours: saved?.pricingType === "PER_HOUR" ? saved.quantity : null,
                selected: !!saved, courtesyQuantity: saved?.courtesyQuantity ?? 0,
                required: !!(!service.archivedAt && service.rpaRequired && service.rpaMinPeople && snapshot.input.guestNumber >= service.rpaMinPeople),
                minPeople: service.rpaMinPeople,
            };
        }),
    };
}

export async function confirmPublicProposalOption(reference: string, request: z.infer<typeof chooseProposalOption>, now = new Date()) {
    if (request.reviewedAdjustment) {
        assertClientDays([request.reviewedAdjustment.input.startDay, request.reviewedAdjustment.input.endDay], now);
    }
    const proposal = await publishedProposal(reference);
    const state = proposal.optionSet;
    if (!state?.published || state.publishedRevision !== request.revision) {
        conflict("Esta versão mudou. Atualize a página para conferir as opções atuais.");
    }
    if (state.selectedOptionId === request.optionId) return { selectedOptionId: request.optionId };
    if (state.selectedOptionId) conflict("O cliente já confirmou uma opção.");
    const snapshots = state.published as unknown as Snapshot[];
    const published = snapshots.find((row) => row.input.id === request.optionId);
    if (!published) throw new HttpResourceNotFoundError("Opção");
    const selected = request.reviewedAdjustment
        ? await adjustedSnapshot(proposal, published, request.reviewedAdjustment.input) : published;
    if (request.reviewedAdjustment && digest(JSON.stringify(selected)) !== request.reviewedAdjustment.key) {
        conflict("A cotação mudou. Confira os valores e recalcule antes de confirmar.");
    }

    return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM proposal WHERE id = ${proposal.id} FOR UPDATE`;
        const claimed = await tx.proposalOptionSet.updateMany({
            where: { proposalId: proposal.id, publishedRevision: request.revision, selectedOptionId: null },
            data: { selectedOptionId: request.optionId, selectedAt: new Date() },
        });
        if (!claimed.count) {
            const current = await tx.proposalOptionSet.findUnique({ where: { proposalId: proposal.id } });
            if (current?.publishedRevision === request.revision && current.selectedOptionId === request.optionId) {
                return { selectedOptionId: request.optionId };
            }
            conflict("A escolha ou o orçamento mudou. Atualize a página.");
        }
        await assertOpen(tx, await tx.proposal.findUniqueOrThrow({ where: { id: proposal.id } }));
        await tx.proposalOptionAcceptance.create({
            data: {
                proposalId: proposal.id, revision: request.revision, optionId: request.optionId,
                snapshot: JSON.parse(JSON.stringify(selected)) as Prisma.InputJsonValue,
            },
        });
        const { input, quote } = selected;
        const before = proposalAuditRequested() ? await lockProposalAuditSnapshot(tx, proposal.id) : null;
        const saved = await tx.proposal.update({
            where: { id: proposal.id },
            data: {
                startDate: new Date(selected.startDate),
                endDate: new Date(selected.endDate),
                guestNumber: input.guestNumber,
                exemptGuestCount: input.exemptGuestCount ?? 0,
                halfGuestCount: input.halfGuestCount ?? 0,
                extraHourCourtesyQuantity: input.extraHourCourtesyQuantity ?? 0,
                extraHourPriceCents: input.extraHourPriceCents ?? null,
                basePrice: quote.basePrice,
                ...(quote.rentalPricing ? { rentalCategoryId: quote.rentalPricing.categoryId, rentalPricing: quote.rentalPricing } : {}),
                extraHoursQty: quote.extraHoursQty,
                extraHourPrice: quote.extraHourPrice,
                totalAmount: selected.totalAmount,
                discountPercent: selected.discountPercent,
                discountAmount: selected.discountAmount,
                proposalServices: {
                    deleteMany: {},
                    create: selected.services.map(({ name, imageUrl, description, ...line }) => ({ ...line, serviceName: name })),
                },
                histories: { create: { action: `Cliente escolheu "${input.name}" na versão ${request.revision} do orçamento.` } },
            },
        });
        await protectClosedCommission(tx, proposal.id, { optionChanged: true });
        if (before) await recordProposalAudit(tx, "PROPOSAL_UPDATED", saved, before, [
            { field: "optionId", before: null, after: request.optionId },
            { field: "publishedRevision", before: null, after: request.revision },
        ]);
        return { selectedOptionId: request.optionId };
    });
}
