import { requiresExplicitProposalPeriod, resolveProposalPeriod } from "../../../functions/proposal-period";
import { wallClockDateIsoFromDate } from "../../../functions/wall-clock-datetime";
import { calcCustomTotalAmount } from "../../../functions/calc-custom-total-amount";
import { adjustVenueUnitPrice, calcProposalAmounts, catalogUnitPrice, validateGuestSplit } from "../../../functions/proposal-amounts";
import { UserRepositoryInterface } from "../../../repositories/interface/user-repository-interface";
import { UpdateProposalInDbParam } from "../../../zod/proposal/update-proposal-in-db-params-schema";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { VenueRepositoryInterface } from "../../../repositories/interface/venue-repository-interface";
import { HistoryRepositoryInterface } from "../../../repositories/interface/history-repository-interface";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { UpdateProposalPerPersonRequestParams } from "../../../zod/proposal/update-proposal-per-person-params-schema";
import { calcEventDuration } from "../../../functions/calc-event-duration";
import { resolveEventCategory } from "../../../functions/event-category";
import { assertChosenServiceHours, quoteServiceLines, serviceCourtesyMap, serviceHoursMap, storedNegotiatedPrices, storedServiceAttendance, sumServiceQuote } from "../../../functions/quote-service-lines";
import { proposalServiceComposition } from "../../../functions/service-menu";
import { storedServiceAddOns } from "../../../functions/quote-service-lines";
import { assertCourtesyAllowed, assertDiscountAllowed, CourtesyAuthorizer, EDIT_PROPOSAL_DENIAL } from "../proposal-quote-authorizer";
import { applyProposalDiscount, discountPercentValue, NO_DISCOUNT } from "../../../functions/proposal-discount";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpConflictError } from "../../../errors/errors-type/htttp-conflict-error";
import { NO_QUOTE_MESSAGE } from "../quote-proposal/use-case-quote-proposal";
import { negotiatedRental, quoteRental, rentalUnit, rentalWrite, resolveRental } from "../rental-pricing";
class UpdateProposalPerPersonUseCase {
    constructor(
        private userRepository: UserRepositoryInterface,
        private venueRepository: VenueRepositoryInterface,
        private serviceRepository: ServiceRepositoryInterface,
        private historyRepository: HistoryRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
        private goalRepository: GoalRepositoryInterface,
        private courtesyAuthorizer?: CourtesyAuthorizer,
    ) { }

    async execute(param: UpdateProposalPerPersonRequestParams, authUserId: string | null = null) {

        // Validate if proposal exists
        const proposal = await this.proposalRepository.getById(param.proposalId)

        if (!proposal) {
            throw new HttpResourceNotFoundError("Orcamento")
        }
        const expectedUpdatedAt = param.expectedUpdatedAt ? new Date(param.expectedUpdatedAt) : undefined;
        if (expectedUpdatedAt && proposal.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
            throw new HttpConflictError("O orçamento foi alterado. Recarregue antes de salvar.", true);
        }
        if (proposal.optionSet?.publishedRevision || (proposal.optionSet?.draftOptionCount ?? 0) > 1) {
            throw new HttpBadRequestError("Use Gerenciar opções para alterar a composição do orçamento.");
        }
        //

        const { date, startDay, endDay, endHour, startHour, totalAmountInput, serviceIds, serviceHours, serviceCourtesy, serviceAttendance, serviceMenus, serviceAddOns, serviceGalleries, guestNumber, venueId, userId, eventCategory, discountPercent, exemptGuestCount, halfGuestCount, extraHourCourtesyQuantity, extraHourPriceCents, negotiatedServicePrices, rentalCategoryId, priceDecision, ...fields } = param.data
        if (serviceAttendance !== undefined || serviceMenus !== undefined || serviceAddOns !== undefined || serviceGalleries !== undefined) {
            if (!this.courtesyAuthorizer) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
            await this.courtesyAuthorizer.assert(authUserId ?? undefined, proposal.venueId, EDIT_PROPOSAL_DENIAL,
                ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
            if (proposal.approved || proposal.termsAccepted || proposal.paid) {
                throw new HttpBadRequestError("A composição aceita precisa de uma nova revisão.");
            }
            for (const gallery of Object.values(serviceGalleries ?? {})) {
                if (!this.serviceRepository.assertGallery) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
                await this.serviceRepository.assertGallery(proposal.venueId, gallery, proposal.id);
            }
        }
        const nextExemption = exemptGuestCount ?? proposal.exemptGuestCount ?? 0;
        const nextHalf = halfGuestCount ?? proposal.halfGuestCount ?? 0;
        const nextExtraCourtesy = extraHourCourtesyQuantity ?? proposal.extraHourCourtesyQuantity ?? 0;
        const nextExtraHourPrice = extraHourPriceCents === undefined ? proposal.extraHourPriceCents : extraHourPriceCents;
        const nextPrices = negotiatedServicePrices ?? storedNegotiatedPrices(proposal.proposalServices)
            .filter((price) => serviceIds.includes(price.serviceId));
        const rest = {
            ...fields,
            eventCategory: resolveEventCategory(param.data.type, eventCategory),
            ...(exemptGuestCount !== undefined ? { exemptGuestCount } : {}),
            ...(halfGuestCount !== undefined ? { halfGuestCount } : {}),
            ...(extraHourCourtesyQuantity !== undefined ? { extraHourCourtesyQuantity } : {}),
            ...(extraHourPriceCents !== undefined ? { extraHourPriceCents } : {}),
        };
        const { startDate, endDate, nights } = resolveProposalPeriod({ date, startDay, endDay, startHour, endHour });
        if (nights !== undefined) {
            if (!this.courtesyAuthorizer) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
            await this.courtesyAuthorizer.assert(
                authUserId ?? undefined, proposal.venueId, EDIT_PROPOSAL_DENIAL, ["EDIT_VENUE_PROPOSALS"],
            );
        }

        const explicitCourtesy = serviceCourtesyMap(serviceCourtesy)
        await assertCourtesyAllowed(this.courtesyAuthorizer, authUserId, proposal.venueId, explicitCourtesy)
        const courtesyByServiceId = serviceCourtesy === undefined
            ? Object.fromEntries((proposal.proposalServices ?? []).filter((line) => serviceIds.includes(line.serviceId))
                .map((line) => [line.serviceId, line.courtesyQuantity ?? 0]))
            : explicitCourtesy
        const percent = param.data.type === "BARTER" ? 0 : discountPercentValue(discountPercent)
        await assertDiscountAllowed(this.courtesyAuthorizer, authUserId, proposal.venueId, percent)

        if (venueId !== proposal.venueId) {
            throw new HttpForbiddenError("O orçamento pertence a outro espaço.");
        }
        const venue = await this.venueRepository.getById({ venueId: proposal.venueId })

        if (!venue) {
            throw new HttpResourceNotFoundError("Locacao")
        }
        const selectedRental = rentalCategoryId ?? proposal.rentalCategoryId;
        if (selectedRental) {
            if (!this.courtesyAuthorizer) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
            await this.courtesyAuthorizer.assert(authUserId ?? undefined, proposal.venueId, EDIT_PROPOSAL_DENIAL,
                ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
            if (proposal.approved || proposal.termsAccepted || proposal.paid || (proposal.amountPaid ?? 0) > 0) {
                throw new HttpBadRequestError("A locação deste orçamento já foi confirmada.");
            }
        }
        const rental = await resolveRental(venue, param.data.type, { startDate, endDate, nights }, selectedRental);

        if (exemptGuestCount !== undefined || nextExemption > 0 || halfGuestCount !== undefined || nextHalf > 0 || extraHourCourtesyQuantity !== undefined || nextExtraCourtesy > 0 || extraHourPriceCents !== undefined || nextExtraHourPrice || negotiatedServicePrices !== undefined || nextPrices.length) {
            if (!this.courtesyAuthorizer) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
            await this.courtesyAuthorizer.assert(authUserId ?? undefined, proposal.venueId, EDIT_PROPOSAL_DENIAL,
                ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
            const unit = rentalUnit(rental) ?? venue.pricingModel;
            if (unit !== "PER_HOUR") validateGuestSplit(nextExemption, nextHalf, Number(guestNumber), unit);
            if (param.data.type === "BARTER" && (nextExemption > 0 || nextHalf > 0 || nextExtraCourtesy > 0 || nextExtraHourPrice || nextPrices.length)) {
                throw new HttpBadRequestError("Permutas não têm convidados pagantes.");
            }
        }

        const savedAcrossDays = proposal.startDate && proposal.endDate &&
            wallClockDateIsoFromDate(proposal.startDate) !== wallClockDateIsoFromDate(proposal.endDate);
        if (!rental && nights === undefined && (
            proposal.type === "OVERNIGHT" ||
            (venue.hasOvernightStay && savedAcrossDays) ||
            requiresExplicitProposalPeriod(proposal.startDate, proposal.endDate)
        )) {
            throw new HttpBadRequestError("Informe o check-in e o checkout para preservar o período do pernoite.");
        }
        const currentLines = proposal.proposalServices ?? [];
        const quotedServices = await this.serviceRepository.listForQuote(param.data.venueId, serviceIds, currentLines.map((line) => line.serviceId))
        const storedById = new Map(currentLines.map((line) => [line.serviceId, line]));
        const hoursByServiceId = serviceHoursMap(serviceHours)
        assertChosenServiceHours(serviceIds, quotedServices, hoursByServiceId, calcEventDuration(startDate, endDate))
        const serviceLines = quoteServiceLines({
            venueId: param.data.venueId,
            serviceIds,
            services: quotedServices,
            guestNumber: Number(guestNumber),
            startDate,
            endDate,
            hoursByServiceId,
            courtesyByServiceId,
            negotiatedPrices: nextPrices,
            attendance: serviceAttendance ?? storedServiceAttendance(currentLines).filter((entry) => serviceIds.includes(entry.serviceId)),
            addOns: { ...storedServiceAddOns(currentLines), ...serviceAddOns },
        }).map((line) => {
            const catalog = quotedServices.find((service) => service.id === line.serviceId);
            const stored = storedById.get(line.serviceId);
            return {
                ...line,
                ...(stored?.serviceName || catalog?.name ? { serviceName: stored?.serviceName ?? catalog?.name } : {}),
                ...proposalServiceComposition(stored, catalog, serviceMenus?.[line.serviceId], serviceGalleries?.[line.serviceId]),
            };
        })
        const totalAmountService = sumServiceQuote(serviceLines)
        const quantity = { guestNumber: Number(guestNumber), exemptGuestCount: nextExemption, halfGuestCount: nextHalf };
        const categoryAmounts = await quoteRental(rental, {
            ...quantity, services: totalAmountService, extraHourCourtesyQuantity: nextExtraCourtesy, extraHourPriceCents: nextExtraHourPrice,
        });
        const hasAcceptedComposition = (proposal.approved || proposal.termsAccepted || proposal.paid) &&
            currentLines.some((line) => line.menu != null || line.gallery != null || line.halfQuantity != null || line.addOns != null);
        if (hasAcceptedComposition && (serviceLines.length !== currentLines.length || serviceLines.some((line) => {
            const stored = storedById.get(line.serviceId);
            return !stored || line.quantity !== stored.quantity || line.courtesyQuantity !== stored.courtesyQuantity ||
                line.unitPrice !== stored.unitPrice || Math.round(line.amount * 100) !== Math.round((stored.amount ?? -1) * 100);
        }))) {
            throw new HttpBadRequestError("Para alterar os serviços contratados, prepare uma revisão do orçamento.");
        }
        const withLines = (update: UpdateProposalInDbParam): UpdateProposalInDbParam => ({
            ...update,
            expectedUpdatedAt,
            data: hasAcceptedComposition ? update.data : { ...update.data, serviceLines },
        })

        let updateProposalInDbParam: UpdateProposalInDbParam;

        if (param.data.type === "BARTER") {
            updateProposalInDbParam = {
                data: {
                    ...rest,
                    endDate,
                    startDate,
                    basePrice: 0,
                    totalAmount: 0,
                    ...NO_DISCOUNT,
                    extraHoursQty: 0,
                    extraHourPrice: 0,
                    guestNumber: Number(guestNumber),
                },
                proposalId: proposal.id
            }

            if (serviceIds) {
                await this.proposalRepository.updateServices({
                    proposalId: proposal.id,
                    serviceIds
                });
            }

            const updateProposal = await this.proposalRepository.update(withLines(
                updateProposalInDbParam
            ));

            if (!updateProposal) {
                throw Error("Erro na conexao com o banco de dados")
            }

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
                    proposalId: updateProposal.id,
                    action: `${user.username} atualizou este orcamento`,
                });
            }

            const formatedResponse = {
                success: true,
                message: `Orcamento criado com sucesso`,
                data: {
                    ...updateProposal
                },
                count: 1,
                type: "Proposal"
            }

            return formatedResponse
        }

        const hasCatalogPrice = categoryAmounts || Boolean(catalogUnitPrice(venue)) && (
            nights !== undefined || venue.pricingModel === "PER_PERSON" || venue.pricingModel === "PER_PERSON_HOUR"
        );

        if (priceDecision && !hasCatalogPrice) throw new HttpBadRequestError(NO_QUOTE_MESSAGE);
        if ((percent > 0 || nextExemption > 0 || nextHalf > 0 || nextExtraCourtesy > 0 || nextExtraHourPrice) && !hasCatalogPrice) throw new HttpBadRequestError(NO_QUOTE_MESSAGE);

        const changedPricing = exemptGuestCount !== undefined || halfGuestCount !== undefined ||
            extraHourCourtesyQuantity !== undefined || extraHourPriceCents !== undefined || negotiatedServicePrices !== undefined ||
            serviceAttendance !== undefined || serviceAddOns !== undefined;
        if (priceDecision || categoryAmounts || ((percent > 0 || Number(totalAmountInput) === proposal.totalAmount || (changedPricing && totalAmountInput === "") ||
            nextExtraCourtesy > 0 || nextExtraHourPrice) && hasCatalogPrice)) {

            const adjusted = categoryAmounts ? null : await adjustVenueUnitPrice(venue, startDate, {
                proposalRepository: this.proposalRepository,
                goalRepository: this.goalRepository,
            });
            const amounts = categoryAmounts ?? (adjusted && calcProposalAmounts({
                venue,
                unitPrice: adjusted.unitPrice,
                hasMonthlyRevenue: adjusted.hasMonthlyRevenue,
                startDate,
                endDate,
                nights,
                guestNumber: Number(guestNumber),
                services: totalAmountService || 0,
                exemptGuestCount: nextExemption,
                halfGuestCount: nextHalf,
                extraHourCourtesyQuantity: nextExtraCourtesy,
                extraHourPriceCents: nextExtraHourPrice,
            }));
            if (!amounts) throw Error("Erro ao calcular o orcamento");
            const calculated = applyProposalDiscount(amounts.totalAmount, percent);
            const entered = Number(totalAmountInput);
            const keep = priceDecision?.action === "keep";
            const useEntered = priceDecision ? priceDecision.manual : !percent && !!totalAmountInput && entered !== proposal.totalAmount;
            const proposed = useEntered ? applyProposalDiscount(entered, 0) : calculated;
            if (priceDecision) {
                if ((useEntered && (!totalAmountInput || percent > 0)) ||
                    Math.round(proposal.totalAmount * 100) !== priceDecision.savedCents ||
                    Math.round(proposed.totalAmount * 100) !== priceDecision.proposedCents) {
                    throw new HttpBadRequestError("O preço mudou. Recarregue o orçamento e confira os valores antes de salvar.");
                }
                if (keep || useEntered) {
                    if (!this.courtesyAuthorizer) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
                    await this.courtesyAuthorizer.assert(authUserId ?? undefined, proposal.venueId, EDIT_PROPOSAL_DENIAL,
                        ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
                }
            }
            const finalPrice = keep ? {
                totalAmount: proposal.totalAmount,
                discountPercent: proposal.discountPercent ?? 0,
                discountAmount: proposal.discountAmount ?? 0,
            } : proposed;
            const manual = keep || (useEntered && Boolean(categoryAmounts || priceDecision) && entered !== amounts.totalAmount);
            const basePrice = manual
                ? Math.round((finalPrice.totalAmount + finalPrice.discountAmount - totalAmountService -
                    amounts.extraHoursQty * amounts.extraHourPrice) * 100) / 100
                : amounts.basePrice;
            if (manual && basePrice < 0) throw new HttpBadRequestError("O valor negociado precisa cobrir os serviços e as horas extras.");
            const detail = manual ? negotiatedRental(categoryAmounts?.rentalPricing, basePrice) : categoryAmounts?.rentalPricing;

            updateProposalInDbParam = {
                data: {
                    ...rest,
                    ...rentalWrite(rental, quantity, basePrice, detail),
                    endDate,
                    startDate,
                    basePrice,
                    ...finalPrice,
                    extraHoursQty: amounts.extraHoursQty,
                    extraHourPrice: amounts.extraHourPrice,
                    serviceIds,
                    guestNumber: Number(guestNumber)
                },
                proposalId: proposal.id
            }

            if (serviceIds) {
                await this.proposalRepository.updateServices({
                    proposalId: proposal.id,
                    serviceIds
                });
            }

            const updatedProposal = await this.proposalRepository.update(withLines(
                updateProposalInDbParam
            ));

            if (!updatedProposal) {
                throw Error("Erro na conexao com o banco de dados")
            }

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
                    proposalId: updatedProposal.id,
                    action: `${user.username} atualizou este orcamento`,
                });
            }

            const formatedResponse = {
                success: true,
                message: `Orcamento attuaizado com sucesso`,
                data: {
                    ...updatedProposal
                },
                count: 1,
                type: "Proposal"
            }

            return formatedResponse
        }

        const {
            basePrice,
            extraHourPrice,
            extraHoursQty,
            totalAmount
        } = date === undefined ? {
            basePrice: Number(totalAmountInput) - totalAmountService,
            totalAmount: Number(totalAmountInput),
            extraHoursQty: 0,
            extraHourPrice: 0,
        } : calcCustomTotalAmount({
            data: {
                date,
                endHour,
                startHour,
                perPersonPrice: 100,
                guests: Number(guestNumber),
                totalAmountInput: Number(totalAmountInput),
                totalAmountService: totalAmountService || 0,
                standardEventDuration: Number(venue.standardEventDuration),
            },
            divisor: "/",
        });

        updateProposalInDbParam = {
            data: {
                ...rest,
                endDate,
                startDate,
                basePrice,
                totalAmount,
                ...NO_DISCOUNT,
                extraHoursQty,
                serviceIds,
                extraHourPrice,
                guestNumber: Number(guestNumber),
            },
            proposalId: proposal.id
        }

        if (serviceIds) {
            await this.proposalRepository.updateServices({
                proposalId: proposal.id,
                serviceIds
            });
        }

        const updatedProposal = await this.proposalRepository.update(withLines(
            updateProposalInDbParam
        ));

        if (!updatedProposal) {
            throw Error("Erro na conexao com o banco de dados")
        }

        if (userId) {
            const user = await this.userRepository.getById(userId)

            if (!user) {
                throw new HttpResourceNotFoundError("Usuario")
            }

            await this.historyRepository.create({
                userId: user.id,
                proposalId: updatedProposal.id,
                action: `${user.username} atualizou este orcamento`,
            });
        }

        const formatedResponse = {
            success: true,
            message: `Orcamento atualizado com sucesso`,
            data: {
                ...updatedProposal
            },
            count: 1,
            type: "Proposal"
        }

        return formatedResponse

    }
}

export { UpdateProposalPerPersonUseCase }
