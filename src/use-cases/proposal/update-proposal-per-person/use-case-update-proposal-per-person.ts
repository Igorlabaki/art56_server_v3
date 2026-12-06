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
import { assertChosenServiceHours, quoteServiceLines, serviceCourtesyMap, serviceHoursMap, storedNegotiatedPrices, sumServiceQuote } from "../../../functions/quote-service-lines";
import { assertCourtesyAllowed, assertDiscountAllowed, CourtesyAuthorizer, EDIT_PROPOSAL_DENIAL } from "../proposal-quote-authorizer";
import { applyProposalDiscount, discountPercentValue, NO_DISCOUNT } from "../../../functions/proposal-discount";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { NO_QUOTE_MESSAGE } from "../quote-proposal/use-case-quote-proposal";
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
        if (proposal.optionSet?.publishedRevision || (proposal.optionSet?.draftOptionCount ?? 0) > 1) {
            throw new HttpBadRequestError("Use Gerenciar opções para alterar a composição do orçamento.");
        }
        //

        const { date, startDay, endDay, endHour, startHour, totalAmountInput, serviceIds, serviceHours, serviceCourtesy, guestNumber, venueId, userId, eventCategory, discountPercent, exemptGuestCount, halfGuestCount, extraHourCourtesyQuantity, extraHourPriceCents, negotiatedServicePrices, ...fields } = param.data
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

        const courtesyByServiceId = serviceCourtesyMap(serviceCourtesy)
        await assertCourtesyAllowed(this.courtesyAuthorizer, authUserId, proposal.venueId, courtesyByServiceId)
        const percent = param.data.type === "BARTER" ? 0 : discountPercentValue(discountPercent)
        await assertDiscountAllowed(this.courtesyAuthorizer, authUserId, proposal.venueId, percent)

        if (venueId !== proposal.venueId) {
            throw new HttpForbiddenError("O orçamento pertence a outro espaço.");
        }
        const venue = await this.venueRepository.getById({ venueId: proposal.venueId })

        if (!venue) {
            throw new HttpResourceNotFoundError("Locacao")
        }

        if (exemptGuestCount !== undefined || nextExemption > 0 || halfGuestCount !== undefined || nextHalf > 0 || extraHourCourtesyQuantity !== undefined || nextExtraCourtesy > 0 || extraHourPriceCents !== undefined || nextExtraHourPrice || negotiatedServicePrices !== undefined || nextPrices.length) {
            if (!this.courtesyAuthorizer) throw new HttpForbiddenError(EDIT_PROPOSAL_DENIAL.message);
            await this.courtesyAuthorizer.assert(authUserId ?? undefined, proposal.venueId, EDIT_PROPOSAL_DENIAL,
                ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
            validateGuestSplit(nextExemption, nextHalf, Number(guestNumber), venue.pricingModel);
            if (param.data.type === "BARTER" && (nextExemption > 0 || nextHalf > 0 || nextExtraCourtesy > 0 || nextExtraHourPrice || nextPrices.length)) {
                throw new HttpBadRequestError("Permutas não têm convidados pagantes.");
            }
        }

        const savedAcrossDays = proposal.startDate && proposal.endDate &&
            wallClockDateIsoFromDate(proposal.startDate) !== wallClockDateIsoFromDate(proposal.endDate);
        if (nights === undefined && (
            proposal.type === "OVERNIGHT" ||
            (venue.hasOvernightStay && savedAcrossDays) ||
            requiresExplicitProposalPeriod(proposal.startDate, proposal.endDate)
        )) {
            throw new HttpBadRequestError("Informe o check-in e o checkout para preservar o período do pernoite.");
        }
        const quotedServices = await this.serviceRepository.listForQuote(param.data.venueId, serviceIds)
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
        })
        const totalAmountService = sumServiceQuote(serviceLines)
        const withLines = (update: UpdateProposalInDbParam): UpdateProposalInDbParam => ({
            ...update,
            data: { ...update.data, serviceLines },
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

        const hasCatalogPrice = Boolean(catalogUnitPrice(venue)) && (
            nights !== undefined || venue.pricingModel === "PER_PERSON" || venue.pricingModel === "PER_PERSON_HOUR"
        );

        if ((percent > 0 || nextExemption > 0 || nextHalf > 0 || nextExtraCourtesy > 0 || nextExtraHourPrice) && !hasCatalogPrice) throw new HttpBadRequestError(NO_QUOTE_MESSAGE);

        if ((percent > 0 || Number(totalAmountInput) === proposal.totalAmount || ((exemptGuestCount !== undefined || halfGuestCount !== undefined || extraHourCourtesyQuantity !== undefined || extraHourPriceCents !== undefined || negotiatedServicePrices !== undefined) && totalAmountInput === "") || nextExtraCourtesy > 0 || nextExtraHourPrice) && hasCatalogPrice) {

            const adjusted = await adjustVenueUnitPrice(venue, startDate, {
                proposalRepository: this.proposalRepository,
                goalRepository: this.goalRepository,
            });
            const amounts = adjusted && calcProposalAmounts({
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
            });
            if (!amounts) throw Error("Erro ao calcular o orcamento");

            updateProposalInDbParam = {
                data: {
                    ...rest,
                    endDate,
                    startDate,
                    basePrice: amounts.basePrice,
                    ...applyProposalDiscount(percent || !totalAmountInput || Number(totalAmountInput) === proposal.totalAmount ? amounts.totalAmount : Number(totalAmountInput), percent),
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
