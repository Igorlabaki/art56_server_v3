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
import { quoteServiceLines, storedNegotiatedPrices, storedServiceAddOns, storedServiceAttendance, sumServiceQuote } from "../../../functions/quote-service-lines";
import { transformDate } from "../../../functions/transform-date";
import {
    formatWallClockTime,
    wallClockDateIsoFromDate,
} from "../../../functions/wall-clock-datetime";
import { GoalRepositoryInterface } from "../../../repositories/interface/goal-repository-interface";
import { HistoryRepositoryInterface } from "../../../repositories/interface/history-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { VenueRepositoryInterface } from "../../../repositories/interface/venue-repository-interface";

const CONFIRMED_MESSAGE = "Este orçamento já foi confirmado e não pode ser recalculado.";
const MULTI_DAY_MESSAGE = "Este orçamento tem mais de um dia. Para mudar o período, fale com a equipe.";
const SAME_DAY_HOURS_MESSAGE = "A quantidade de horas precisa terminar no mesmo dia.";
const NO_PRICE_MESSAGE = "Este espaço não permite recalcular o orçamento por aqui. Fale com a equipe.";
const HISTORY_ACTION = "Cliente atualizou data, convidados e horas pelo link";

type RecalculatePublicProposalParams = {
    proposalId: string;
    date: string;
    guestNumber: number;
    hours: number;
    preview?: true;
    reviewKey?: string;
};

type VenueForRecalc = VenueForAmounts & {
    maxGuest: number | null;
};

class RecalculatePublicProposalUseCase {
    constructor(
        private venueRepository: VenueRepositoryInterface,
        private serviceRepository: ServiceRepositoryInterface,
        private historyRepository: HistoryRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
        private goalRepository: GoalRepositoryInterface,
    ) { }

    async execute(params: RecalculatePublicProposalParams) {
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

        const hourly = proposal.rentalPricing && typeof proposal.rentalPricing === "object" &&
            !Array.isArray(proposal.rentalPricing) && proposal.rentalPricing.unit === "PER_HOUR";
        const originalEndDay = wallClockDateIsoFromDate(proposal.endDate);
        if (wallClockDateIsoFromDate(proposal.startDate) !== originalEndDay &&
            !(hourly && formatWallClockTime(proposal.endDate) === "00:00" && +proposal.endDate - +proposal.startDate <= 86_400_000)) {
            throw new HttpBadRequestError(MULTI_DAY_MESSAGE);
        }

        const venue = await this.venueRepository.getById({ venueId: proposal.venueId }) as VenueForRecalc | null;

        if (!venue) {
            throw new HttpResourceNotFoundError("Locacao");
        }

        if (venue.maxGuest && params.guestNumber > venue.maxGuest) {
            throw new HttpBadRequestError(`A capacidade do espaço é de até ${venue.maxGuest} pessoas.`);
        }

        const startHour = formatWallClockTime(proposal.startDate);
        const endHour = hourly ? startHour : endHourOnTheSameDay(startHour, params.hours);
        const dates = transformDate({
            date: params.date,
            startHour,
            endHour,
        });
        const startDate = dates.startDate;
        const minutes = Math.round(params.hours * 60);
        const endDate = hourly ? new Date(+startDate + minutes * 60_000) : dates.endDate;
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

function endHourOnTheSameDay(startHour: string, hours: number): string {
    const [hourText, minuteText] = startHour.split(":");
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const endHour = hour + hours;

    if (!Number.isInteger(hour) || !Number.isInteger(minute) || !Number.isInteger(hours) || endHour > 23) {
        throw new HttpBadRequestError(SAME_DAY_HOURS_MESSAGE);
    }

    return `${String(endHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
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
