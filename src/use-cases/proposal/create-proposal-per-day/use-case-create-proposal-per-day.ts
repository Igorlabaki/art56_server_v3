import {
    formatWallClockDateBr,
    isPastEventDay,
    isWallClockDayInRange,
    PAST_EVENT_DAY_MESSAGE,
    wallClockMonth,
    wallClockWeekdayEn,
    wallClockYear,
} from "../../../functions/wall-clock-datetime";
import { differenceInCalendarDays } from 'date-fns';
import { calcEventDuration } from "../../../functions/calc-event-duration";
import { resolveEventCategory } from "../../../functions/event-category";
import { transformDate } from "../../../functions/transform-date";
import { resolveVenueMinimumPrice } from "../../../functions/resolve-minimum-price";
import { assertChosenServiceHours, quoteServiceLines, serviceCourtesyMap, serviceHoursMap, sumServiceQuote } from "../../../functions/quote-service-lines";
import { assertCourtesyAllowed, CourtesyAuthorizer } from "../proposal-quote-authorizer";
import { UserRepositoryInterface } from "../../../repositories/interface/user-repository-interface";
import { VenueRepositoryInterface } from "../../../repositories/interface/venue-repository-interface";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { HistoryRepositoryInterface } from "../../../repositories/interface/history-repository-interface";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { NotificationRepositoryInterface } from "../../../repositories/interface/notification-repository-interface";
import { CreateProposalPerDayRequestParamsSchema } from "../../../zod/proposal/create-proposal-per-day-params-schema";
import { CreateProposalInDbParams, ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { SeasonalFee, Venue } from "@prisma/client";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { UserVenuePermissionRepositoryInterface } from "../../../repositories/interface/user-venue-permission-repository-interface";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { authorizeRentalCreation, negotiatedRental, quoteRental, rejectUnpublishedAnonymousRental, rentalNights, rentalWrite, resolveRental } from "../rental-pricing";
import { attributionReplayResponse, isAttributionReplay, lockReferralOrigin, prepareAttribution } from "../../partners/attribute";


class CreateProposalPerDayUseCase {
    constructor(
        private userRepository: UserRepositoryInterface,
        private goalRepository: GoalRepositoryInterface,
        private venueRepository: VenueRepositoryInterface,
        private userVenuePermissionRepository: UserVenuePermissionRepositoryInterface,
        private serviceRepository: ServiceRepositoryInterface,
        private historyRepository: HistoryRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
        private notificationRepository: NotificationRepositoryInterface,
        private courtesyAuthorizer?: CourtesyAuthorizer,
    ) { }

    async execute(params: CreateProposalPerDayRequestParamsSchema, authUserId: string | null = null, now = new Date()) {
        lockReferralOrigin(params);
        prepareAttribution(params);
        if (params.linkTreeReferralCode) {
            const replay = await this.proposalRepository.findLinkTreeReplay?.(params);
            if (replay) return attributionReplayResponse(replay);
        }
        let createProposalPerDayInDb: CreateProposalInDbParams;

        const { startDay, endDay, endHour, startHour, totalAmountInput, serviceIds, serviceHours, serviceCourtesy, guestNumber, userId, eventCategory, rentalCategoryId, ...fields } = params
        if (!authUserId && [startDay, endDay].some((day) => isPastEventDay(day, now))) {
            throw new HttpBadRequestError(PAST_EVENT_DAY_MESSAGE);
        }

        const courtesyByServiceId = serviceCourtesyMap(serviceCourtesy)
        await assertCourtesyAllowed(this.courtesyAuthorizer, authUserId, params.venueId, courtesyByServiceId)

        const venue = await this.venueRepository.getById({ venueId: params.venueId }) as Venue & { seasonalFee: SeasonalFee[] };

        if (!venue) {
            throw new HttpResourceNotFoundError("Locacao")
        }

        const userVenuePermission = await this.userVenuePermissionRepository.getUserVenuePermission({organizationId: venue.organizationId, userId: userId as string, venueId: venue.id})
        

        const legacy = !rentalCategoryId || rentalCategoryId === venue.legacyRentalCategoryId;
        const checkIn = legacy ? venue.checkIn || startHour : startHour;
        const checkOut = legacy ? venue.checkOut || endHour : endHour;
        const { startDate } = transformDate({ date: startDay, endHour: checkIn, startHour: checkIn, divisor: "/" });
        const { endDate } = transformDate({ date: endDay, endHour: checkOut, startHour: checkOut, divisor: "/" });
        const rental = await resolveRental(venue, params.type, { startDate, endDate, nights: rentalNights(startDate, endDate) }, rentalCategoryId, true);
        rejectUnpublishedAnonymousRental(authUserId, rentalCategoryId, rental?.category);
        await authorizeRentalCreation(venue, rentalCategoryId, Number(totalAmountInput ?? 0), authUserId, this.courtesyAuthorizer, Boolean(rental && !rentalCategoryId));
        const quantity = { guestNumber: Number(guestNumber) };
        const rest = { ...fields, ...rentalWrite(rental, quantity), eventCategory: resolveEventCategory(params.type, eventCategory) };
        const quotedServices = await this.serviceRepository.listForQuote(params.venueId, serviceIds)
        const hoursByServiceId = serviceHoursMap(serviceHours)
        assertChosenServiceHours(serviceIds, quotedServices, hoursByServiceId, calcEventDuration(startDate, endDate))
        const serviceLines = quoteServiceLines({
            copyComposition: true,
            venueId: params.venueId,
            serviceIds,
            services: quotedServices,
            guestNumber: Number(guestNumber),
            startDate,
            endDate,
            hoursByServiceId,
            courtesyByServiceId,
        })
        const totalAmountService = sumServiceQuote(serviceLines)

        const categoryAmounts = await quoteRental(rental, { ...quantity, services: totalAmountService });
        if (categoryAmounts) {
            const requestedAmount = Number(totalAmountInput ?? 0);
            const manual = requestedAmount === categoryAmounts.totalAmount ? 0 : requestedAmount;
            const basePrice = manual ? Math.round((manual - totalAmountService) * 100) / 100 : categoryAmounts.basePrice;
            if (basePrice < 0) throw new HttpBadRequestError("O valor negociado precisa cobrir os serviços.");
            const pricing = manual ? negotiatedRental(categoryAmounts.rentalPricing, basePrice) : categoryAmounts.rentalPricing;
            const proposal = await this.proposalRepository.createPerDay({
                ...rest, ...rentalWrite(rental, quantity, basePrice, pricing),
                startDate, endDate, serviceIds, serviceLines, ...quantity,
                basePrice, totalAmount: manual || categoryAmounts.totalAmount, extraHoursQty: 0, extraHourPrice: 0,
            });
            if (!proposal) throw new Error("Erro na conexão com o banco de dados.");
            if (isAttributionReplay(proposal)) return attributionReplayResponse(proposal);
            await this.notificationRepository.create({
                venueId: venue.id, proposalId: proposal.id, type: "PROPOSAL",
                content: `Novo orçamento de ${proposal.completeClientName}, para ${formatWallClockDateBr(startDate)}`,
            });
            const actor = authUserId ? await this.userRepository.getById(authUserId) : null;
            await this.historyRepository.create({
                proposalId: proposal.id,
                ...(actor ? { userId: actor.id, username: actor.username } : {}),
                action: actor ? `${actor.username} criou este orçamento` : "Cliente criou este orçamento pelo site",
            });
            return { success: true, message: "Orçamento criado com sucesso", data: proposal, count: 1, type: "Proposal" };
        }

        if (params.type === "BARTER") {
            createProposalPerDayInDb = {
                ...rest,
                endDate,
                startDate,
                serviceIds,
                serviceLines,
                basePrice: 0,
                totalAmount: 0,
                extraHoursQty: 0,
                extraHourPrice: 0,
                guestNumber: Number(guestNumber),
            }

            const newProposal = await this.proposalRepository.createPerDay(
                createProposalPerDayInDb
            );

            if (!newProposal) {
                throw Error("Erro na conexao com o banco de dados")
            }
            if (isAttributionReplay(newProposal)) return attributionReplayResponse(newProposal);

            

            await this.notificationRepository.create({
                venueId: params.venueId,
                proposalId: newProposal.id,
                content: `Novo orcamento do(a) ${newProposal.completeClientName
                    } de permuta, para data  ${formatWallClockDateBr(newProposal.startDate)} ate  a data ${formatWallClockDateBr(newProposal.endDate)}`,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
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

        if (Number(totalAmountInput) === 0 && venue.pricingModel === "PER_DAY" && venue.pricePerDay) {
            const { seasonalFee } = venue;
            const daysBetween = differenceInCalendarDays(endDate, startDate);
            let pricePerDay = venue.pricePerDay;

            if (seasonalFee?.length) {
                const eventDayOfWeek = wallClockWeekdayEn(startDate);
                const totalAdjustment = seasonalFee.reduce((adjustment, fee) => {
                    const isSurcharge = fee.type === "SURCHARGE";
                    const feeValue = isSurcharge ? fee.fee : -fee.fee;
                    const isInSeason = fee.startDay && fee.endDay
                        ? isWallClockDayInRange(startDate, fee.startDay, fee.endDay)
                        : false;
                    const isAffectedDay = fee.affectedDays
                        ? fee.affectedDays.split(",").map(d => d.trim().toLowerCase()).includes(eventDayOfWeek) || fee.affectedDays.includes("all")
                        : false;
                    return adjustment + (isInSeason || isAffectedDay ? feeValue : 0);
                }, 0);

                pricePerDay += pricePerDay * totalAdjustment / 100;
            }

            const totalPerSelectMonth = await this.proposalRepository.monthlyRevenueAnalysis({
                venueId: venue.id,
                year: wallClockYear(startDate),
                month: wallClockMonth(startDate),
                approved: true
            })

            if (totalPerSelectMonth) {
                const goal = await this.goalRepository.findByVenueAndRevenue({
                    venueId: venue.id,
                    monthlyRevenue: totalPerSelectMonth,
                    targetMonth: String(wallClockMonth(startDate))
                })

                if (goal?.increasePercent) {
                    pricePerDay += pricePerDay * goal?.increasePercent / 100
                }

                const basePrice = daysBetween * pricePerDay;
                const totalAmount = basePrice + (totalAmountService || 0);
                
                let finalBasePrice = basePrice;
                let finalTotalAmount = totalAmount;
                if (resolveVenueMinimumPrice(venue, startDate) && totalAmount < resolveVenueMinimumPrice(venue, startDate)) {
                    finalBasePrice = resolveVenueMinimumPrice(venue, startDate);
                    finalTotalAmount = resolveVenueMinimumPrice(venue, startDate) + (totalAmountService || 0);
                }

                const createProposalPerPersonInDb = {
                    ...rest,
                    endDate,
                    startDate,
                    basePrice: finalBasePrice,
                    serviceIds,
                serviceLines,
                    totalAmount: finalTotalAmount,
                    extraHoursQty: 0,
                    extraHourPrice: 0,
                    guestNumber: Number(guestNumber),
                };

                const newProposal = await this.proposalRepository.createPerPerson(createProposalPerPersonInDb);
                if (!newProposal) throw Error("Erro na conexao com o banco de dados");
                if (isAttributionReplay(newProposal)) return attributionReplayResponse(newProposal);

                await this.notificationRepository.create({
                    venueId: params.venueId,
                    proposalId: newProposal.id,
                    content: `Novo orçamento de ${newProposal.completeClientName} no valor de ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(newProposal.totalAmount)}, para ${formatWallClockDateBr(newProposal.startDate)}`,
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

            const basePrice = daysBetween * pricePerDay;
            const totalAmount = basePrice + (totalAmountService || 0);
            let finalBasePrice = basePrice;
            let finalTotalAmount = totalAmount;
            if (resolveVenueMinimumPrice(venue, startDate) && totalAmount < resolveVenueMinimumPrice(venue, startDate)) {
                finalBasePrice = resolveVenueMinimumPrice(venue, startDate);
                finalTotalAmount = resolveVenueMinimumPrice(venue, startDate) + (totalAmountService || 0);
            }

            const createProposalPerDayInDb = {
                ...rest,
                endDate,
                startDate,
                serviceIds,
                serviceLines,
                basePrice: finalBasePrice,
                extraHoursQty: 0,
                extraHourPrice: 0,
                totalAmount: finalTotalAmount,
                guestNumber: Number(guestNumber),
            };

            const newProposal = await this.proposalRepository.createPerDay(createProposalPerDayInDb);
            if (!newProposal) throw Error("Erro na conexão com o banco de dados");
            if (isAttributionReplay(newProposal)) return attributionReplayResponse(newProposal);

            await this.notificationRepository.create({
                venueId: params.venueId,
                proposalId: newProposal.id,
                content: `Novo orçamento de ${newProposal.completeClientName} no valor de ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(newProposal.totalAmount)}, para ${formatWallClockDateBr(newProposal.startDate)} até ${formatWallClockDateBr(newProposal.endDate)}`,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId);
                if (!user) throw new HttpResourceNotFoundError("Usuário");
                await this.historyRepository.create({
                    userId: user.id,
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
                count: 1,
                data: newProposal,
                type: "Proposal",
            };
        } else if (Number(totalAmountInput) === 0 && venue.pricingModel === "PER_PERSON_DAY" && venue.pricePerPersonDay) {
            const { seasonalFee } = venue;
            const daysBetween = differenceInCalendarDays(endDate, startDate);
            let pricePerPersonDay = venue.pricePerPersonDay;

            if (seasonalFee?.length) {
                const eventDayOfWeek = wallClockWeekdayEn(startDate);
                const totalAdjustment = seasonalFee.reduce((adjustment, fee) => {
                    const isSurcharge = fee.type === "SURCHARGE";
                    const feeValue = isSurcharge ? fee.fee : -fee.fee;
                    const isInSeason = fee.startDay && fee.endDay
                        ? isWallClockDayInRange(startDate, fee.startDay, fee.endDay)
                        : false;
                    const isAffectedDay = fee.affectedDays
                        ? fee.affectedDays.split(",").map(d => d.trim().toLowerCase()).includes(eventDayOfWeek) || fee.affectedDays.includes("all")
                        : false;
                    return adjustment + (isInSeason || isAffectedDay ? feeValue : 0);
                }, 0);

                pricePerPersonDay += pricePerPersonDay * totalAdjustment / 100;
            }

            const totalPerSelectMonth = await this.proposalRepository.monthlyRevenueAnalysis({
                venueId: venue.id,
                year: wallClockYear(startDate),
                month: wallClockMonth(startDate),
                approved: true
            })

            if (totalPerSelectMonth) {
                const goal = await this.goalRepository.findByVenueAndRevenue({
                    venueId: venue.id,
                    monthlyRevenue: totalPerSelectMonth,
                    targetMonth: String(wallClockMonth(startDate))
                })

                if (goal?.increasePercent) {
                    pricePerPersonDay += pricePerPersonDay * goal?.increasePercent / 100
                }

                const basePrice = daysBetween * (pricePerPersonDay * Number(guestNumber));
                const totalAmount = basePrice + (totalAmountService || 0);

                let finalBasePrice = basePrice;
                let finalTotalAmount = totalAmount;
                if (resolveVenueMinimumPrice(venue, startDate) && totalAmount < resolveVenueMinimumPrice(venue, startDate)) {
                    finalBasePrice = resolveVenueMinimumPrice(venue, startDate);
                    finalTotalAmount = resolveVenueMinimumPrice(venue, startDate) + (totalAmountService || 0);
                }

                createProposalPerDayInDb = {
                    ...rest,
                    endDate,
                    startDate,
                    serviceIds,
                serviceLines,
                    basePrice: finalBasePrice,
                    totalAmount: finalTotalAmount,
                    extraHoursQty: 0,
                    extraHourPrice: 0,
                    guestNumber: Number(guestNumber),
                }

                const newProposal = await this.proposalRepository.createPerDay(
                    createProposalPerDayInDb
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
                        }).format(newProposal.totalAmount)}, para data  ${formatWallClockDateBr(newProposal.startDate)} ate  a data ${formatWallClockDateBr(newProposal.endDate)}`,
                    type: "PROPOSAL",
                });

                if (userId) {
                    const user = await this.userRepository.getById(userId)

                    if (!user) {
                        throw new HttpResourceNotFoundError("Usuario")
                    }

                    await this.historyRepository.create({
                        userId: user.id,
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
                    count: 1,
                    data: {
                        ...newProposal
                    },
                    type: "Proposal"
                }

                return formatedResponse
            }

            const basePrice = daysBetween * (pricePerPersonDay * Number(guestNumber));
            const totalAmount = basePrice + (totalAmountService || 0);
            let finalBasePrice = basePrice;
            let finalTotalAmount = totalAmount;
            if (resolveVenueMinimumPrice(venue, startDate) && totalAmount < resolveVenueMinimumPrice(venue, startDate)) {
                finalBasePrice = resolveVenueMinimumPrice(venue, startDate);
                finalTotalAmount = resolveVenueMinimumPrice(venue, startDate) + (totalAmountService || 0);
            }

            createProposalPerDayInDb = {
                ...rest,
                endDate,
                startDate,
                serviceIds,
                serviceLines,
                basePrice: finalBasePrice,
                totalAmount: finalTotalAmount,
                extraHoursQty: 0,
                extraHourPrice: 0,
                guestNumber: Number(guestNumber),
            }

            const newProposal = await this.proposalRepository.createPerDay(
                createProposalPerDayInDb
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
                    }).format(newProposal.totalAmount)}, para data  ${formatWallClockDateBr(newProposal.startDate)} ate  a data ${formatWallClockDateBr(newProposal.endDate)}`,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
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
                count: 1,
                data: {
                    ...newProposal
                },
                type: "Proposal"
            }

            return formatedResponse
        } else {
            const basePrice = (Number(totalAmountInput) || 0) - (totalAmountService || 0);
            const totalAmount = Number(totalAmountInput) || 0;
            const finalBasePrice = basePrice;
            const finalTotalAmount = totalAmount;

            createProposalPerDayInDb = {
                ...rest,
                endDate,
                startDate,
                basePrice: finalBasePrice,
                serviceIds,
                serviceLines,
                extraHoursQty: 0,
                extraHourPrice: 0,
                guestNumber: Number(guestNumber),
                totalAmount: finalTotalAmount,
            }

            const newProposal = await this.proposalRepository.createPerDay(
                createProposalPerDayInDb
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
                    }).format(newProposal.totalAmount)}, para data  ${formatWallClockDateBr(newProposal.startDate)} ate  a data ${formatWallClockDateBr(newProposal.endDate)}`,
                type: "PROPOSAL",
            });

            if (userId) {
                const user = await this.userRepository.getById(userId)

                if (!user) {
                    throw new HttpResourceNotFoundError("Usuario")
                }

                await this.historyRepository.create({
                    userId: user.id,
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

            return formatedResponse;
        }
    }
}

export { CreateProposalPerDayUseCase }
