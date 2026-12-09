import { createHash } from "node:crypto";
import { Prisma, ProposalType } from "@prisma/client";
import { HttpConflictError } from "../../../errors/errors-type/htttp-conflict-error";
import { quoteRental, rentalUnit, rentalWrite, resolveRental } from "../rental-pricing";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import {
    adjustVenueUnitPrice,
    calcProposalAmounts,
    ProposalAmounts,
    VenueForAmounts,
} from "../../../functions/proposal-amounts";
import { applyProposalDiscount, discountRemovedSuffix } from "../../../functions/proposal-discount";
import { calcEventDuration } from "../../../functions/calc-event-duration";
import { quoteServiceLines, serviceHoursOverEventMessage, storedNegotiatedPrices, storedServiceAddOns, storedServiceAttendance, sumServiceQuote } from "../../../functions/quote-service-lines";
import { transformDate } from "../../../functions/transform-date";
import {
    formatWallClockTime,
    isPastEventDay,
    PAST_EVENT_DAY_MESSAGE,
    wallClockDateIsoFromDate,
} from "../../../functions/wall-clock-datetime";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { HistoryRepositoryInterface } from "../../../repositories/interface/history-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { VenueRepositoryInterface } from "../../../repositories/interface/venue-repository-interface";

const CONFIRMED_MESSAGE = "Este orçamento já foi confirmado e não pode ser recalculado.";
const MULTI_DAY_MESSAGE = "Este orçamento tem mais de um dia. Para mudar o período, fale com a equipe.";
const END_AFTER_START_MESSAGE = "O horário de fim deve ser posterior ao horário de início.";
const EMPTY_WINDOW_MESSAGE = "O horário da casa não forma uma faixa no mesmo dia. Para mudar o horário, fale com a equipe.";
const NO_PRICE_MESSAGE = "Este espaço não permite recalcular o orçamento por aqui. Fale com a equipe.";
const HISTORY_ACTION = "Cliente atualizou data, horário e convidados pelo link";

type RecalculatePublicProposalParams = {
    proposalId: string;
    date: string;
    guestNumber: number;
    startHour: string;
    endHour: string;
    preview?: true;
    reviewKey?: string;
};

type VenueForRecalc = VenueForAmounts & {
    maxGuest: number | null;
    openingHour?: string | null;
    closingHour?: string | null;
};

class RecalculatePublicProposalUseCase {
    constructor(
        private venueRepository: VenueRepositoryInterface,
        private serviceRepository: ServiceRepositoryInterface,
        private historyRepository: HistoryRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
        private goalRepository: GoalRepositoryInterface,
    ) { }

    async execute(params: RecalculatePublicProposalParams, now = new Date()) {
        if (isPastEventDay(params.date, now)) throw new HttpBadRequestError(PAST_EVENT_DAY_MESSAGE);
        const proposal = await this.proposalRepository.getById(params.proposalId);

        if (!proposal) {
            throw new HttpResourceNotFoundError("Orcamento");
        }

        if (proposal.approved || proposal.paid || (proposal.rentalCategoryId && (proposal.termsAccepted || (proposal.amountPaid ?? 0) > 0))) {
            throw new HttpBadRequestError(CONFIRMED_MESSAGE);
        }
        if (proposal.optionSet?.publishedRevision) {
            throw new HttpBadRequestError("Peça ao espaço um ajuste nas opções publicadas.");
        }

        if (wallClockDateIsoFromDate(proposal.startDate) !== wallClockDateIsoFromDate(proposal.endDate)) {
            throw new HttpBadRequestError(MULTI_DAY_MESSAGE);
        }

        const venue = await this.venueRepository.getById({ venueId: proposal.venueId }) as VenueForRecalc | null;

        if (!venue) {
            throw new HttpResourceNotFoundError("Locacao");
        }

        if (venue.maxGuest && params.guestNumber > venue.maxGuest) {
            throw new HttpBadRequestError(`A capacidade do espaço é de até ${venue.maxGuest} pessoas.`);
        }

        const storedStart = formatWallClockTime(proposal.startDate);
        const storedEnd = formatWallClockTime(proposal.endDate);
        assertChosenClocks(params.startHour, params.endHour, storedStart, storedEnd, venue.openingHour, venue.closingHour);
        const dates = transformDate({
            date: params.date,
            startHour: params.startHour,
            endHour: params.endHour,
        });
        const startDate = dates.startDate;
        const endDate = dates.endDate;
        const rental = await resolveRental(venue, proposal.type, { startDate, endDate }, proposal.rentalCategoryId);

        const storedServices = proposalServices(proposal as { proposalServices?: StoredService[] });
        const serviceIds = storedServices.map((item) => item.serviceId);
        const hoursByServiceId: Record<string, number> = {};
        const courtesyByServiceId: Record<string, number> = {};
        for (const item of storedServices) {
            if (item.pricingType === "PER_HOUR" && typeof item.quantity === "number") {
                hoursByServiceId[item.serviceId] = item.quantity;
            }
            if (typeof item.courtesyQuantity === "number" && item.courtesyQuantity > 0) {
                courtesyByServiceId[item.serviceId] = item.courtesyQuantity;
            }
        }
        const eventHours = calcEventDuration(startDate, endDate);
        for (const quantity of Object.values(hoursByServiceId)) {
            if (quantity > eventHours) throw new HttpBadRequestError(serviceHoursOverEventMessage(eventHours));
        }
        const serviceLines = quoteServiceLines({
            venueId: venue.id,
            serviceIds,
            services: await this.serviceRepository.listForQuote(venue.id, serviceIds, serviceIds),
            guestNumber: params.guestNumber,
            startDate,
            endDate,
            hoursByServiceId,
            courtesyByServiceId,
            courtesyMode: "clamp",
            negotiatedPrices: storedNegotiatedPrices(storedServices),
            attendance: storedServiceAttendance(storedServices),
            addOns: storedServiceAddOns(storedServices),
        });
        const totalAmountService = sumServiceQuote(serviceLines);

        const guestSplit = clampStoredGuestSplit(
            proposal.exemptGuestCount ?? 0,
            proposal.halfGuestCount ?? 0,
            params.guestNumber,
            (rentalUnit(rental) ?? venue.pricingModel) === "PER_PERSON" || (rentalUnit(rental) ?? venue.pricingModel) === "PER_PERSON_HOUR",
        );
        const categoryAmounts = await quoteRental(rental, { ...guestSplit, guestNumber: params.guestNumber, services: totalAmountService });
        const amounts = categoryAmounts ?? await this.calculateAmounts({
            venue,
            startDate,
            endDate,
            guestNumber: params.guestNumber,
            services: totalAmountService,
            proposalType: proposal.type,
            exemptGuestCount: guestSplit.exemptGuestCount,
            halfGuestCount: guestSplit.halfGuestCount,
            extraHourCourtesyQuantity: proposal.extraHourCourtesyQuantity,
            extraHourPriceCents: proposal.extraHourPriceCents,
        });

        const storedPercent = proposal.discountPercent ?? 0;
        const unchanged =
            wallClockDateIsoFromDate(startDate) === wallClockDateIsoFromDate(proposal.startDate) &&
            params.guestNumber === proposal.guestNumber &&
            +startDate === +proposal.startDate &&
            +endDate === +proposal.endDate;
        const discount = applyProposalDiscount(amounts.totalAmount, unchanged ? storedPercent : 0);
        const rentalData = rentalWrite(rental, { ...guestSplit, guestNumber: params.guestNumber }, amounts.basePrice, categoryAmounts?.rentalPricing);
        const result = {
            id: proposal.id, startDate, endDate, guestNumber: params.guestNumber,
            basePrice: amounts.basePrice, extraHoursQty: amounts.extraHoursQty, extraHourPrice: amounts.extraHourPrice,
            ...discount, ...rentalData,
        };
        if (rental) {
            const reviewKey = createHash("sha256").update(JSON.stringify([proposal.updatedAt, result, serviceLines])).digest("hex");
            if (params.preview) return { success: true, message: "Cotação revisada", data: { ...result, reviewKey } };
            if (params.reviewKey !== reviewKey) {
                const error = new HttpConflictError("Confira o valor atualizado antes de confirmar.");
                error.message = "Confira o valor atualizado antes de confirmar.";
                throw error;
            }
        }

        const updated = await this.proposalRepository.update({
            proposalId: proposal.id,
            ...(rental ? { expectedUpdatedAt: proposal.updatedAt } : {}),
            data: {
                startDate,
                endDate,
                guestNumber: params.guestNumber,
                ...(proposal.exemptGuestCount ? { exemptGuestCount: guestSplit.exemptGuestCount } : {}),
                ...(proposal.halfGuestCount ? { halfGuestCount: guestSplit.halfGuestCount } : {}),
                ...(proposal.extraHourCourtesyQuantity ? { extraHourCourtesyQuantity: amounts.extraHourCourtesyQuantity ?? 0 } : {}),
                basePrice: amounts.basePrice,
                extraHoursQty: amounts.extraHoursQty,
                extraHourPrice: amounts.extraHourPrice,
                ...discount,
                ...rentalData,
                serviceIds,
                serviceLines,
            },
        }).catch((error: unknown) => {
            if (rental && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
                const conflict = new HttpConflictError("O orçamento mudou. Recalcule e revise novamente.");
                conflict.message = "O orçamento mudou. Recalcule e revise novamente.";
                throw conflict;
            }
            throw error;
        });

        if (!updated) {
            throw new Error("Erro na conexao com o banco de dados");
        }

        await this.historyRepository.create({
            proposalId: updated.id,
            action: HISTORY_ACTION + (unchanged ? "" : discountRemovedSuffix(storedPercent)),
        });

        return {
            success: true,
            message: "Orçamento atualizado",
            data: {
                id: updated.id,
                startDate,
                endDate,
                guestNumber: params.guestNumber,
                ...(proposal.exemptGuestCount ? { exemptGuestCount: guestSplit.exemptGuestCount } : {}),
                ...(proposal.halfGuestCount ? { halfGuestCount: guestSplit.halfGuestCount } : {}),
                ...(proposal.extraHourCourtesyQuantity ? { extraHourCourtesyQuantity: amounts.extraHourCourtesyQuantity ?? 0 } : {}),
                basePrice: amounts.basePrice,
                extraHoursQty: amounts.extraHoursQty,
                extraHourPrice: amounts.extraHourPrice,
                ...discount,
                ...rentalData,
            },
        };
    }

    private async calculateAmounts(input: {
        venue: VenueForRecalc;
        startDate: Date;
        endDate: Date;
        guestNumber: number;
        services: number;
        proposalType: ProposalType;
        exemptGuestCount: number;
        halfGuestCount: number;
        extraHourCourtesyQuantity?: number;
        extraHourPriceCents?: number | null;
    }): Promise<ProposalAmounts> {
        if (input.proposalType === "BARTER" || input.venue.pricingModel === "TIERED") {
            throw new HttpBadRequestError(NO_PRICE_MESSAGE);
        }

        const adjusted = await adjustVenueUnitPrice(input.venue, input.startDate, {
            proposalRepository: this.proposalRepository,
            goalRepository: this.goalRepository,
        });
        if (!adjusted) {
            throw new HttpBadRequestError(NO_PRICE_MESSAGE);
        }

        const amounts = calcProposalAmounts({
            venue: input.venue,
            unitPrice: adjusted.unitPrice,
            hasMonthlyRevenue: adjusted.hasMonthlyRevenue,
            startDate: input.startDate,
            endDate: input.endDate,
            guestNumber: input.guestNumber,
            services: input.services,
            exemptGuestCount: input.exemptGuestCount,
            halfGuestCount: input.halfGuestCount,
            extraHourCourtesyQuantity: input.extraHourCourtesyQuantity,
            clampExtraCourtesy: true,
            extraHourPriceCents: input.extraHourPriceCents,
        });
        if (!amounts) {
            throw new HttpBadRequestError(NO_PRICE_MESSAGE);
        }

        return amounts;
    }
}

function clampStoredGuestSplit(exempt: number, half: number, guests: number, supported: boolean) {
    if (!supported) return { exemptGuestCount: 0, halfGuestCount: 0 };
    const halfGuestCount = Math.min(half, guests);
    return { halfGuestCount, exemptGuestCount: Math.min(exempt, guests - halfGuestCount) };
}

function clockMinutes(value: string): number | null {
    const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || (minute !== 0 && minute !== 30)) return null;
    return hour * 60 + minute;
}

function hasSlot(openMin: number, closeMin: number) {
    for (let minute = 0; minute <= 23 * 60 + 30; minute += 30) {
        if (minute >= openMin && minute <= closeMin) return true;
    }
    return false;
}

function clockAllowed(time: string, opening?: string | null, closing?: string | null) {
    const minutes = clockMinutes(time);
    if (minutes == null) return false;
    const openText = opening?.trim() ?? "";
    const closeText = closing?.trim() ?? "";
    if (!openText && !closeText) return true;
    const openMin = openText ? clockMinutes(openText) : 0;
    const closeMin = closeText ? clockMinutes(closeText) : 24 * 60;
    if (openMin == null || closeMin == null || (openText && closeText && !hasSlot(openMin, closeMin))) return false;
    return minutes >= openMin && minutes <= closeMin;
}

function windowMessage(opening?: string | null, closing?: string | null) {
    const openText = opening?.trim() ?? "";
    const closeText = closing?.trim() ?? "";
    const openMin = openText ? clockMinutes(openText) : null;
    const closeMin = closeText ? clockMinutes(closeText) : null;
    if (openText && closeText && (openMin == null || closeMin == null || !hasSlot(openMin, closeMin))) {
        return EMPTY_WINDOW_MESSAGE;
    }
    if (openText && closeText) return `O horário precisa ficar entre ${openText} e ${closeText}.`;
    if (openText) return `O horário precisa ser a partir das ${openText}.`;
    if (closeText) return `O horário precisa ser até ${closeText}.`;
    return EMPTY_WINDOW_MESSAGE;
}

function assertChosenClocks(
    startHour: string,
    endHour: string,
    storedStart: string,
    storedEnd: string,
    opening?: string | null,
    closing?: string | null,
) {
    const start = clockMinutes(startHour);
    const end = clockMinutes(endHour);
    if (start == null || end == null || end <= start) {
        throw new HttpBadRequestError(END_AFTER_START_MESSAGE);
    }
    if (startHour === storedStart && endHour === storedEnd) return;
    if (!clockAllowed(startHour, opening, closing) || !clockAllowed(endHour, opening, closing)) {
        throw new HttpBadRequestError(windowMessage(opening, closing));
    }
}

type StoredService = {
    addOns?: unknown;
    halfQuantity?: number | null;
    manualAttendance?: boolean | null;
    negotiatedPrice?: boolean;
    unitPrice?: number | null;
    serviceId: string;
    quantity?: number | null;
    courtesyQuantity?: number | null;
    pricingType?: string | null;
};

function proposalServices(proposal: { proposalServices?: StoredService[] }) {
    return proposal.proposalServices ?? [];
}

export { RecalculatePublicProposalUseCase };
