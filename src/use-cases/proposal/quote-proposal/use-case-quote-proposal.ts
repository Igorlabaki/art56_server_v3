import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { calcEventDuration } from "../../../functions/calc-event-duration";
import { adjustVenueUnitPrice, calcProposalAmounts } from "../../../functions/proposal-amounts";
import {
    assertChosenServiceHours,
    ServiceQuoteLine,
    quoteServiceLines,
    serviceCourtesyMap,
    serviceHoursMap,
    sumServiceQuote,
} from "../../../functions/quote-service-lines";
import { resolveProposalPeriod } from "../../../functions/proposal-period";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { QuoteProposalBody } from "../../../zod/proposal/quote-proposal-schema";
import { EDIT_PROPOSAL_DENIAL, ProposalQuoteAuthorizer } from "../proposal-quote-authorizer";
import { negotiatedRental, quoteRental, rentalWrite, RentalPricingSnapshot, resolveRental } from "../rental-pricing";

export const NO_QUOTE_MESSAGE = "Este espaço não calcula o orçamento sozinho. Informe o Total.";

export type ProposalQuote = {
    basePrice: number;
    extraHoursQty: number;
    extraHourPrice: number;
    totalAmountService: number;
    totalAmount: number;
    minimumApplied: boolean;
    guestNumber?: number;
    payingGuestCount?: number;
    halfGuestCount?: number;
    extraHoursAvailable?: number;
    automaticExtraHourPrice?: number;
    extraHourCourtesyQuantity?: number;
    serviceLines?: ServiceQuoteLine[];
    rentalPricing?: RentalPricingSnapshot;
};

const BARTER_QUOTE: ProposalQuote = {
    basePrice: 0,
    extraHoursQty: 0,
    extraHourPrice: 0,
    totalAmountService: 0,
    totalAmount: 0,
    minimumApplied: false,
};

class QuoteProposalUseCase {
    constructor(
        private authorizer: Pick<ProposalQuoteAuthorizer, "assert">,
        private serviceRepository: Pick<ServiceRepositoryInterface, "listForQuote">,
        private proposalRepository: Pick<ProposalRepositoryInterface, "monthlyRevenueAnalysis">,
        private goalRepository: Pick<GoalRepositoryInterface, "findByVenueAndRevenue">,
    ) { }

    async execute(params: QuoteProposalBody & { userId?: string; manualSubtotalCents?: number }, includeServiceLines = false, forOption = false,
        publishedVenue?: Awaited<ReturnType<ProposalQuoteAuthorizer["assert"]>>, retainedServiceIds?: string[]) {
        const { startDate, endDate, nights } = resolveProposalPeriod(params);
        const venue = publishedVenue ?? (forOption
            ? await this.authorizer.assert(params.userId, params.venueId, EDIT_PROPOSAL_DENIAL, ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"])
            : nights === undefined
            ? await this.authorizer.assert(params.userId, params.venueId)
            : await this.authorizer.assert(params.userId, params.venueId, undefined, [
                "VIEW_VENUE_PROPOSALS", "EDIT_VENUE_INFO", "EDIT_VENUE_PROPOSALS",
            ]));
        const rental = await resolveRental(venue, params.type, { startDate, endDate, nights }, params.rentalCategoryId, !forOption);
        if (params.type === "BARTER") {
            return this.respond(BARTER_QUOTE);
        }

        const services = retainedServiceIds
            ? await this.serviceRepository.listForQuote(venue.id, params.serviceIds, retainedServiceIds)
            : await this.serviceRepository.listForQuote(venue.id, params.serviceIds);
        const hoursByServiceId = serviceHoursMap(params.serviceHours);
        assertChosenServiceHours(params.serviceIds, services, hoursByServiceId, calcEventDuration(startDate, endDate));
        const serviceLines = quoteServiceLines({
            venueId: venue.id,
            serviceIds: params.serviceIds,
            services,
            guestNumber: params.guestNumber,
            startDate,
            endDate,
            hoursByServiceId,
            courtesyByServiceId: serviceCourtesyMap(params.serviceCourtesy),
            negotiatedPrices: params.negotiatedServicePrices,
            attendance: params.serviceAttendance,
            addOns: params.serviceAddOns,
        }).map((line) => ({
            ...line,
            name: services.find((service) => service.id === line.serviceId)?.name?.trim() || "Serviço",
        }));
        const totalAmountService = sumServiceQuote(serviceLines);

        if (!rental && params.manualSubtotalCents === undefined && nights === undefined && venue.pricingModel !== "PER_PERSON" && venue.pricingModel !== "PER_PERSON_HOUR") {
            throw new HttpBadRequestError(NO_QUOTE_MESSAGE);
        }

        const categoryAmounts = await quoteRental(rental, { ...params, services: totalAmountService });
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
            exemptGuestCount: params.exemptGuestCount,
            halfGuestCount: params.halfGuestCount,
            extraHourCourtesyQuantity: params.extraHourCourtesyQuantity,
            previewExtras: params.extraHourCourtesyQuantity !== undefined || params.extraHourPriceCents !== undefined,
            extraHourPriceCents: params.extraHourPriceCents,
            guestNumber: params.guestNumber,
            services: totalAmountService,
        }));
        const rentalPricing = rentalWrite(rental, params, amounts?.basePrice, categoryAmounts?.rentalPricing).rentalPricing;
        if (params.manualSubtotalCents !== undefined) {
            const extraCents = Math.round((amounts ? amounts.extraHoursQty * amounts.extraHourPrice : 0) * 100);
            const baseCents = params.manualSubtotalCents - Math.round(totalAmountService * 100) - extraCents;
            if (baseCents < 0) {
                throw new HttpBadRequestError("O valor negociado precisa cobrir os serviços e as horas extras.");
            }
            return this.respond({
                ...(amounts || BARTER_QUOTE),
                basePrice: baseCents / 100,
                totalAmount: params.manualSubtotalCents / 100,
                minimumApplied: false,
                totalAmountService,
                ...(rentalPricing ? { rentalPricing: negotiatedRental(rentalPricing, baseCents / 100) } : {}),
                ...(includeServiceLines ? { serviceLines } : {}),
            });
        }
        if (!amounts) {
            throw new HttpBadRequestError(NO_QUOTE_MESSAGE);
        }

        return this.respond({
            ...amounts,
            totalAmountService,
            ...(rentalPricing ? { rentalPricing } : {}),
            ...(includeServiceLines ? { serviceLines } : {}),
            ...(params.exemptGuestCount === undefined && params.halfGuestCount === undefined ? {} : {
                guestNumber: params.guestNumber,
                payingGuestCount: params.guestNumber - (params.exemptGuestCount ?? 0),
                halfGuestCount: params.halfGuestCount ?? 0,
            }),
        });
    }

    private respond(data: ProposalQuote) {
        return {
            success: true,
            message: "Cotação calculada",
            data,
        };
    }
}

export { QuoteProposalUseCase };
