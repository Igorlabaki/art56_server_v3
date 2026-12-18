import { formatWallClockDateBr, isPastEventDay, PAST_EVENT_DAY_MESSAGE } from "../../../functions/wall-clock-datetime";
import { transformDate } from "../../../functions/transform-date";
import { calcCustomTotalAmount } from "../../../functions/calc-custom-total-amount";
import { calcStandartTotalAmount } from "../../../functions/calc-standart-total-amount";
import { UserRepositoryInterface } from "../../../repositories/interface/user-repository-interface";
import { VenueRepositoryInterface } from "../../../repositories/interface/venue-repository-interface";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { HistoryRepositoryInterface } from "../../../repositories/interface/history-repository-interface";
import { NotificationRepositoryInterface } from "../../../repositories/interface/notification-repository-interface";
import { CreateProposalPerPersonRequestParamsSchema } from "../../../zod/proposal/create-proposal-per-person-params-schema"
import { CreateProposalInDbParams, ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface"
import { calcEventDuration } from "../../../functions/calc-event-duration";
import { resolveEventCategory } from "../../../functions/event-category";
import { calcBasePrice } from "../../../functions/calc-base-price";
import { adjustVenueUnitPrice, calcProposalAmounts, validateGuestSplit } from "../../../functions/proposal-amounts";
import { assertChosenServiceHours, quoteServiceLines, serviceCourtesyMap, serviceHoursMap, sumServiceQuote } from "../../../functions/quote-service-lines";
import { Payment, SeasonalFee, Venue } from "@prisma/client";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { assertCourtesyAllowed, assertDiscountAllowed, CourtesyAuthorizer, COURTESY_DENIAL } from "../proposal-quote-authorizer";
import { applyProposalDiscount, discountPercentValue, NO_DISCOUNT } from "../../../functions/proposal-discount";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { NO_QUOTE_MESSAGE } from "../quote-proposal/use-case-quote-proposal";
import { authorizeRentalCreation, negotiatedRental, quoteRental, rejectUnpublishedAnonymousRental, rentalUnit, rentalWrite, resolveRental } from "../rental-pricing";
import { attributionReplayResponse, isAttributionReplay, lockReferralOrigin, prepareAttribution } from "../../partners/attribute";

class CreateProposalPerPersonUseCase {
    constructor(
        private userRepository: UserRepositoryInterface,
        private goalRepository: GoalRepositoryInterface,
        private venueRepository: VenueRepositoryInterface,
        private serviceRepository: ServiceRepositoryInterface,
        private historyRepository: HistoryRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
        private notificationRepository: NotificationRepositoryInterface,
        private courtesyAuthorizer?: CourtesyAuthorizer,
    ) { }

    async execute(params: CreateProposalPerPersonRequestParamsSchema, authUserId: string | null = null, now = new Date()) {
        lockReferralOrigin(params);
        prepareAttribution(params);
        if (params.linkTreeReferralCode) {
            const replay = await this.proposalRepository.findLinkTreeReplay?.(params);
            if (replay) return attributionReplayResponse(replay);
        }
        let createProposalPerPersonInDb: CreateProposalInDbParams;
        const { date, endHour, startHour, totalAmountInput, serviceIds, serviceHours, serviceCourtesy, guestNumber, userId, eventCategory, discountPercent, exemptGuestCount, halfGuestCount, extraHourCourtesyQuantity, extraHourPriceCents, negotiatedServicePrices, rentalCategoryId, ...fields } = params
        if (!authUserId && isPastEventDay(date, now)) throw new HttpBadRequestError(PAST_EVENT_DAY_MESSAGE);

        const courtesyByServiceId = serviceCourtesyMap(serviceCourtesy)
        await assertCourtesyAllowed(this.courtesyAuthorizer, authUserId, params.venueId, courtesyByServiceId)
        const percent = params.type === "BARTER" ? 0 : discountPercentValue(discountPercent)
        await assertDiscountAllowed(this.courtesyAuthorizer, authUserId, params.venueId, percent)

        const quotedDates = transformDate({ date, endHour, startHour, divisor: "/" })
        const quotedServices = await this.serviceRepository.listForQuote(params.venueId, serviceIds)
        const hoursByServiceId = serviceHoursMap(serviceHours)
        assertChosenServiceHours(serviceIds, quotedServices, hoursByServiceId, calcEventDuration(quotedDates.startDate, quotedDates.endDate))
        const serviceLines = quoteServiceLines({
            copyComposition: true,
            venueId: params.venueId,
            serviceIds,
            services: quotedServices,
            guestNumber: Number(guestNumber),
            startDate: quotedDates.startDate,
            endDate: quotedDates.endDate,
            hoursByServiceId,
            courtesyByServiceId,
            negotiatedPrices: negotiatedServicePrices,
        })
        const totalAmountService = sumServiceQuote(serviceLines)
        const totalAmountInputFormated = totalAmountInput ? Number(totalAmountInput) : 0
        const venue = await this.venueRepository.getById({ venueId: params.venueId }) as Venue & { seasonalFee: SeasonalFee[] } & { Payment: Payment[] };
        if (!venue) {
            throw new HttpResourceNotFoundError("Locacao")
        }
        const rental = await resolveRental(venue, params.type, quotedDates, rentalCategoryId, true);
        rejectUnpublishedAnonymousRental(authUserId, rentalCategoryId, rental?.category);
        await authorizeRentalCreation(venue, rentalCategoryId, totalAmountInputFormated, authUserId, this.courtesyAuthorizer, Boolean(rental && !rentalCategoryId));
        const quantity = { guestNumber: Number(guestNumber), exemptGuestCount, halfGuestCount };
        const rest = { ...fields, ...rentalWrite(rental, quantity), eventCategory: resolveEventCategory(params.type, eventCategory), exemptGuestCount: exemptGuestCount || undefined, halfGuestCount: halfGuestCount || undefined, extraHourCourtesyQuantity: extraHourCourtesyQuantity || undefined, extraHourPriceCents };

        if (exemptGuestCount || halfGuestCount || extraHourCourtesyQuantity || extraHourPriceCents || negotiatedServicePrices?.length) {
            if (!this.courtesyAuthorizer) throw new HttpForbiddenError(COURTESY_DENIAL.message);
            await this.courtesyAuthorizer.assert(authUserId ?? undefined, venue.id, COURTESY_DENIAL);
            const unit = rentalUnit(rental) ?? venue.pricingModel;
            if (unit !== "PER_HOUR") validateGuestSplit(exemptGuestCount ?? 0, halfGuestCount ?? 0, Number(guestNumber), unit);
            if (params.type === "BARTER") throw new HttpBadRequestError("Permutas não têm convidados pagantes.");
        }

        if (params.type === "BARTER") {
            const { endDate, startDate } = transformDate({ date: params.date, endHour: params.endHour, startHour: params.startHour, divisor: "/" })

            createProposalPerPersonInDb = {
                ...rest,
                endDate,
                startDate,
                serviceIds,
                serviceLines,
                basePrice: 0,
                totalAmount: 0,
                ...NO_DISCOUNT,
                extraHoursQty: 0,
                extraHourPrice: 0,
                guestNumber: Number(guestNumber),
            }

            const newProposal = await this.proposalRepository.createPerPerson(
                createProposalPerPersonInDb
            );

            if (!newProposal) {
                throw Error("Erro na conexao com o banco de dados")
            }
            if (isAttributionReplay(newProposal)) return attributionReplayResponse(newProposal);

            const notificationContent = `Novo orcamento do(a) ${newProposal.completeClientName} de permuta, para data ${formatWallClockDateBr(newProposal.startDate)}`;

            // Criar notificação no banco
            await this.notificationRepository.create({
                venueId: params.venueId,
                proposalId: newProposal.id,
                content: notificationContent,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
                    username: user.username,
                    proposalId: newProposal.id,
                    action: `${user.username} criou este orcamento`,
                });
            }

            const formatedResponse = {
                success: true,
                message: `Orcamento criado com sucesso`,
                data: {
                    ...newProposal
                },
                count: 1,
                type: "Proposal"
            }

            return formatedResponse
        }

        const categoryAmounts = await quoteRental(rental, {
            ...quantity, services: totalAmountService, extraHourCourtesyQuantity, extraHourPriceCents,
        });
        const hasCatalogPrice = categoryAmounts ||
            (venue.pricingModel === "PER_PERSON" && venue.pricePerPerson) ||
            (venue.pricingModel === "PER_PERSON_HOUR" && venue.pricePerPersonHour);

        if ((percent > 0 || exemptGuestCount || halfGuestCount || extraHourCourtesyQuantity || extraHourPriceCents) && !hasCatalogPrice) throw new HttpBadRequestError(NO_QUOTE_MESSAGE);

        if (categoryAmounts || ((percent > 0 || Number(totalAmountInputFormated) === 0 || Boolean(extraHourCourtesyQuantity || extraHourPriceCents)) && hasCatalogPrice)) {
            const { endDate, startDate } = transformDate({ date, endHour, startHour });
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
                guestNumber: Number(guestNumber),
                services: totalAmountService || 0,
                exemptGuestCount,
                halfGuestCount,
                extraHourCourtesyQuantity,
                extraHourPriceCents,
            }));
            if (!amounts) throw Error("Erro ao calcular o orcamento");
            const manual = Boolean(categoryAmounts && totalAmountInputFormated && !percent && totalAmountInputFormated !== categoryAmounts.totalAmount);
            const basePrice = manual ? Math.round((totalAmountInputFormated - totalAmountService) * 100) / 100 : amounts.basePrice;
            if (manual && basePrice < 0) throw new HttpBadRequestError("O valor negociado precisa cobrir os serviços.");
            const pricing = manual ? negotiatedRental(categoryAmounts?.rentalPricing, basePrice) : categoryAmounts?.rentalPricing;

            const newProposal = await this.proposalRepository.createPerPerson({
                ...rest,
                ...rentalWrite(rental, quantity, basePrice, pricing),
                endDate,
                startDate,
                basePrice,
                serviceIds,
                serviceLines,
                ...applyProposalDiscount(percent || !totalAmountInputFormated ? amounts.totalAmount : totalAmountInputFormated, percent),
                extraHoursQty: amounts.extraHoursQty,
                extraHourPrice: amounts.extraHourPrice,
                guestNumber: Number(guestNumber),
            });
            if (!newProposal) throw Error("Erro na conexao com o banco de dados");
            if (isAttributionReplay(newProposal)) return attributionReplayResponse(newProposal);

            const notificationContent = `Novo orcamento de ${newProposal.completeClientName} no valor de ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(newProposal.totalAmount)}, para ${formatWallClockDateBr(newProposal.startDate)}`;

            // Envia notificação e histórico
            await this.notificationRepository.create({
                venueId: params.venueId,
                proposalId: newProposal.id,
                content: notificationContent,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId);
                if (!user) throw new HttpResourceNotFoundError("Usuário");
                await this.historyRepository.create({
                    userId: user.id,
                    username: user.username,
                    proposalId: newProposal.id,
                    action: `${user.username} criou este orçamento`,
                });
            } else {
                await this.historyRepository.create({
                    proposalId: newProposal.id,
                    action: `Cliente criou este orçamento pelo site`,
                });
            }

            return {
                success: true,
                message: "Orçamento criado com sucesso",
                data: newProposal,
                count: 1,
                type: "Proposal",
            };
        }

        if (totalAmountInput) {
            const {
                basePrice,
                endDate,
                extraHourPrice,
                extraHoursQty,
                startDate,
                totalAmount
            } = calcCustomTotalAmount({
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

            createProposalPerPersonInDb = {
                ...rest,
                endDate,
                startDate,
                basePrice,
                serviceIds,
                serviceLines,
                totalAmount,
                ...NO_DISCOUNT,
                extraHoursQty,
                extraHourPrice,
                guestNumber: Number(guestNumber),
            }


            const newProposal = await this.proposalRepository.createPerPerson(
                createProposalPerPersonInDb
            );


            if (!newProposal) {
                throw Error("Erro na conexao com o banco de dados")
            }
            if (isAttributionReplay(newProposal)) return attributionReplayResponse(newProposal);

            await this.notificationRepository.create({
                venueId: params.venueId,
                proposalId: newProposal.id,
                content: `Novo orcamento do(a) ${newProposal.completeClientName
                    } no valor de ${new Intl.NumberFormat("pt-BR", {
                        style: "currency",
                        currency: "BRL",
                        minimumFractionDigits: 0,
                        maximumFractionDigits: 0,
                    }).format(newProposal.totalAmount)}, para data  ${formatWallClockDateBr(newProposal.startDate)}`,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
                    username: user.username,
                    proposalId: newProposal.id,
                    action: `${user.username} criou este orcamento`,
                });
            }

            if (!userId) {
                await this.historyRepository.create({
                    proposalId: newProposal.id,
                    action: `Cliente criou este orcamento pelo site`,
                });
            }

            const formatedResponse = {
                success: true,
                message: `Orcamento criado com sucesso`,
                data: {
                    ...newProposal
                },
                count: 1,
                type: "Proposal"
            }

            return formatedResponse
        }
    }

}

export { CreateProposalPerPersonUseCase }
