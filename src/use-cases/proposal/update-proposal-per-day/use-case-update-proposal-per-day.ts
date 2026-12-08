
import { SeasonalFee, Venue } from "@prisma/client";
import { differenceInCalendarDays } from "date-fns";
import { transformDate } from "../../../functions/transform-date";
import { resolveVenueMinimumPrice } from "../../../functions/resolve-minimum-price";
import { adjustProposalUnitPrice } from "../../../functions/adjust-proposal-unit-price";
import { UserRepositoryInterface } from "../../../repositories/interface/user-repository-interface";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { UpdateProposalInDbParam } from "../../../zod/proposal/update-proposal-in-db-params-schema";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { VenueRepositoryInterface } from "../../../repositories/interface/venue-repository-interface";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { HistoryRepositoryInterface } from "../../../repositories/interface/history-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { UpdateProposalPerDayRequestParams } from "../../../zod/proposal/update-proposal-per-day--params-schema";
import { calcEventDuration } from "../../../functions/calc-event-duration";
import { resolveEventCategory } from "../../../functions/event-category";
import { assertChosenServiceHours, quoteServiceLines, serviceCourtesyMap, serviceHoursMap, sumServiceQuote } from "../../../functions/quote-service-lines";
import { assertCourtesyAllowed, CourtesyAuthorizer } from "../proposal-quote-authorizer";
import { NO_DISCOUNT } from "../../../functions/proposal-discount";
import { parseWallClockDateParts } from "../../../functions/wall-clock-datetime";
import { updateProposalPerPersonRequestParams } from "../../../zod/proposal/update-proposal-per-person-params-schema";
import type { UpdateProposalPerPersonUseCase } from "../update-proposal-per-person/use-case-update-proposal-per-person";

class UpdateProposalPerDayUseCase {
    constructor(
        private userRepository: UserRepositoryInterface,
        private venueRepository: VenueRepositoryInterface,
        private serviceRepository: ServiceRepositoryInterface,
        private historyRepository: HistoryRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
        private goalRepository: GoalRepositoryInterface,
        private courtesyAuthorizer?: CourtesyAuthorizer,
        private updateCategorized?: Pick<UpdateProposalPerPersonUseCase, "execute">,
    ) { }

    async execute(param: UpdateProposalPerDayRequestParams, authUserId: string | null = null) {

        // Validate if proposal exists
        const proposal = await this.proposalRepository.getById(param.proposalId)

        if (!proposal) {
            throw new HttpResourceNotFoundError("Orcamento")
        }
        if (param.data.rentalCategoryId || proposal.rentalCategoryId) {
            if (!this.updateCategorized) throw new HttpBadRequestError("Use o editor de orçamento para alterar a categoria.");
            const iso = (value: string) => {
                const { year, month, day } = parseWallClockDateParts(value);
                return `${year}-${month}-${day}`;
            };
            return this.updateCategorized.execute(updateProposalPerPersonRequestParams.parse({
                proposalId: param.proposalId,
                data: {
                    ...param.data,
                    type: param.data.rentalCategoryId ? param.data.type : proposal.type,
                    eventCategory: param.data.eventCategory ?? proposal.eventCategory,
                    startDay: iso(param.data.startDay), endDay: iso(param.data.endDay),
                },
            }), authUserId);
        }
        if (proposal.optionSet?.publishedRevision || (proposal.optionSet?.draftOptionCount ?? 0) > 1) {
            throw new HttpBadRequestError("Use Gerenciar opções para alterar a composição do orçamento.");
        }
        //

        const { startDay, endDay, endHour, startHour, totalAmountInput, serviceIds, serviceHours, serviceCourtesy, guestNumber, userId, eventCategory, ...fields } = param.data
        const rest = { ...fields, eventCategory: resolveEventCategory(param.data.type, eventCategory) }

        const courtesyByServiceId = serviceCourtesyMap(serviceCourtesy)
        await assertCourtesyAllowed(this.courtesyAuthorizer, authUserId, proposal.venueId, courtesyByServiceId)
        
         const { startDate } = transformDate({ date: startDay, endHour: endHour, startHour: startHour, divisor: "/" })
         const { endDate } = transformDate({ date: endDay, endHour: endHour, startHour: startHour, divisor: "/" })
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
         })
         const totalAmountService = sumServiceQuote(serviceLines)
         const withLines = (update: UpdateProposalInDbParam): UpdateProposalInDbParam => ({
             ...update,
             data: { ...update.data, serviceLines, ...NO_DISCOUNT },
         })
 
         const venue = await this.venueRepository.getById({venueId: param.data.venueId})
 
         if (!venue) {
             throw new HttpResourceNotFoundError("Locacao")
         }
 

        let updateProposalInDbParam: UpdateProposalInDbParam;

        if (param.data.type === "BARTER") {
            updateProposalInDbParam = {
                data:{
                    ...rest,
                    endDate,
                    startDate,
                    basePrice: 0,
                    totalAmount: 0,
                    extraHoursQty: 0,
                    extraHourPrice: 0,
                    guestNumber: Number(guestNumber),
                },
                proposalId: proposal.id
            }

            if(serviceIds){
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


        if(Number(totalAmountInput) === proposal.totalAmount && venue.pricingModel === "PER_DAY" && venue.pricePerDay){

            const daysBetween = differenceInCalendarDays(endDate, startDate);
            const venueWithFees = venue as Venue & { seasonalFee?: SeasonalFee[] };
            const { unitPrice: pricePerDay } = await adjustProposalUnitPrice({
                unitPrice: venue.pricePerDay,
                seasonalFee: venueWithFees.seasonalFee,
                startDate,
                venueId: venue.id,
                proposalRepository: this.proposalRepository,
                goalRepository: this.goalRepository,
            });
            const calculatedBasePrice = daysBetween * pricePerDay;
            const totalAmount = calculatedBasePrice + (totalAmountService || 0);
            let basePrice = calculatedBasePrice;
            let finalTotalAmount = totalAmount;
            if (resolveVenueMinimumPrice(venue, startDate) && totalAmount < resolveVenueMinimumPrice(venue, startDate)) {
                basePrice = resolveVenueMinimumPrice(venue, startDate);
                finalTotalAmount = resolveVenueMinimumPrice(venue, startDate) + (totalAmountService || 0);
            }
          
            updateProposalInDbParam = {
                data:{
                    ...rest,
                    endDate,
                    startDate,
                    basePrice,
                    totalAmount: finalTotalAmount,
                    extraHoursQty: 0,
                    extraHourPrice: 0,
                    guestNumber: Number(guestNumber)
                },
                proposalId: proposal.id
            }

            if(serviceIds){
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
                message: `Orcamento atuaizado com sucesso`,
                data: {
                    ...updatedProposal
                },
                count: 1,
                type: "Proposal"
            }

            return formatedResponse
        }

        if(Number(totalAmountInput) === proposal.totalAmount && venue.pricingModel === "PER_PERSON_DAY" && venue.pricePerPersonDay){

            const daysBetween = differenceInCalendarDays(endDate, startDate);
            const venueWithFees = venue as Venue & { seasonalFee?: SeasonalFee[] };
            const { unitPrice: pricePerPersonDay } = await adjustProposalUnitPrice({
                unitPrice: venue.pricePerPersonDay,
                seasonalFee: venueWithFees.seasonalFee,
                startDate,
                venueId: venue.id,
                proposalRepository: this.proposalRepository,
                goalRepository: this.goalRepository,
            });
            const calculatedBasePrice = daysBetween * (pricePerPersonDay * Number(guestNumber));
            const totalAmount = calculatedBasePrice + (totalAmountService || 0);
            let basePrice = calculatedBasePrice;
            let finalTotalAmount = totalAmount;
            if (resolveVenueMinimumPrice(venue, startDate) && totalAmount < resolveVenueMinimumPrice(venue, startDate)) {
                basePrice = resolveVenueMinimumPrice(venue, startDate);
                finalTotalAmount = resolveVenueMinimumPrice(venue, startDate) + (totalAmountService || 0);
            }
          
            updateProposalInDbParam = {
                data:{
                    ...rest,
                    endDate,
                    startDate,
                    basePrice,
                    totalAmount: finalTotalAmount,
                    extraHoursQty: 0,
                    extraHourPrice: 0,
                    guestNumber: Number(guestNumber)
                },
                proposalId: proposal.id
            }

            if(serviceIds){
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
                message: `Orcamento atuaizado com sucesso`,
                data: {
                    ...updatedProposal
                },
                count: 1,
                type: "Proposal"
            }

            return formatedResponse
        }

        const basePrice = (Number(totalAmountInput) || 0) - (totalAmountService || 0)

        updateProposalInDbParam = {
            data:{
                ...rest,
                endDate,
                startDate,
                basePrice,
                extraHoursQty: 0,
                extraHourPrice: 0,
                guestNumber: Number(guestNumber),
                totalAmount: Number(totalAmountInput) || 0,
            },
            proposalId: proposal.id
        }

        if(serviceIds){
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
            data:{
                ...updatedProposal
            },
            count: 1,
            type: "Proposal"
        }

        return formatedResponse 
    }
}

export { UpdateProposalPerDayUseCase }
