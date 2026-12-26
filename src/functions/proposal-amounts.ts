import { PricingModel, SeasonalFee } from "@prisma/client";
import { GoalRepositoryInterface } from "../repositories/interface/goal-repository-interface";
import { ProposalRepositoryInterface } from "../repositories/interface/proposal-repository-interface";
import { calcEventDuration } from "./calc-event-duration";
import { calcExtraHourPrice } from "./calc-extra-hour-price";
import { calcExtraHoursQty } from "./calc-extra-hours-qty";
import { MinimumPricePeriodRange, resolveVenueMinimumPrice } from "./resolve-minimum-price";
import {
    isWallClockDayInRange,
    wallClockMonth,
    wallClockWeekdayEn,
    wallClockYear,
} from "./wall-clock-datetime";

import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";

export function supportsGuestExemption(model: PricingModel): boolean {
    return model === "PER_PERSON" || model === "PER_PERSON_HOUR";
}

export function validateGuestExemption(count: number, guests: number, model: PricingModel): number {
    if (!Number.isInteger(count) || count < 0 || count > guests) {
        throw new HttpBadRequestError("Informe uma quantidade de convidados isentos entre zero e o total de convidados.");
    }
    if (count > 0 && !supportsGuestExemption(model)) {
        throw new HttpBadRequestError("Esta modalidade não permite isentar convidados da locação.");
    }
    return count;
}

export function validateHalfGuestCount(count: number, guests: number, model: PricingModel): number {
    if (!Number.isInteger(count) || count < 0 || count > guests) {
        throw new HttpBadRequestError("Informe uma quantidade de convidados meia entre zero e o total de convidados.");
    }
    if (count > 0 && !supportsGuestExemption(model)) {
        throw new HttpBadRequestError("Esta modalidade não permite cobrar meia na locação.");
    }
    return count;
}

export function validateGuestSplit(exempt: number, half: number, guests: number, model: PricingModel) {
    const exemptCount = validateGuestExemption(exempt, guests, model);
    const halfCount = validateHalfGuestCount(half, guests, model);
    if (exemptCount + halfCount > guests) {
        throw new HttpBadRequestError("Isentos e meia, somados, não passam do total de convidados.");
    }
    return { exemptCount, halfCount, billableGuests: guests - exemptCount - halfCount / 2 };
}

export type VenueForAmounts = {
    id: string;
    legacyRentalCategoryId?: string | null;
    rentalCategoriesPublicEnabled?: boolean;
    pricingModel: PricingModel;
    pricePerPerson?: number | null;
    pricePerPersonHour?: number | null;
    pricePerDay?: number | null;
    pricePerPersonDay?: number | null;
    standardEventDuration?: number | null;
    minimumPrice?: number | null;
    minimumPricePeriods?: MinimumPricePeriodRange[] | null;
    seasonalFee?: SeasonalFee[] | null;
};

export type ProposalAmounts = {
    basePrice: number;
    extraHoursQty: number;
    extraHourPrice: number;
    totalAmount: number;
    minimumApplied: boolean;
    extraHoursAvailable?: number;
    automaticExtraHourPrice?: number;
    extraHourCourtesyQuantity?: number;
};

export type AdjustedUnitPrice = {
    unitPrice: number;
    hasMonthlyRevenue: boolean;
};

export function catalogUnitPrice(venue: VenueForAmounts): number | null {
    if (venue.pricingModel === "PER_PERSON") return venue.pricePerPerson ?? null;
    if (venue.pricingModel === "PER_PERSON_HOUR") return venue.pricePerPersonHour ?? null;
    if (venue.pricingModel === "PER_DAY") return venue.pricePerDay ?? null;
    if (venue.pricingModel === "PER_PERSON_DAY") return venue.pricePerPersonDay ?? null;
    return null;
}

export function applyWallClockSeason(
    unitPrice: number,
    seasonalFee: SeasonalFee[] | null | undefined,
    startDate: Date,
): number {
    if (!seasonalFee?.length) {
        return unitPrice;
    }

    const eventDayOfWeek = wallClockWeekdayEn(startDate);
    const totalAdjustment = seasonalFee.reduce((adjustment, fee) => {
        const feeValue = fee.type === "SURCHARGE" ? fee.fee : -fee.fee;
        const isInSeason = fee.startDay && fee.endDay
            ? isWallClockDayInRange(startDate, fee.startDay, fee.endDay)
            : false;
        const isAffectedDay = fee.affectedDays
            ? fee.affectedDays.split(",").map((day) => day.trim().toLowerCase()).includes(eventDayOfWeek)
                || fee.affectedDays.includes("all")
            : false;
        return adjustment + (isInSeason || isAffectedDay ? feeValue : 0);
    }, 0);

    return unitPrice + (unitPrice * totalAdjustment) / 100;
}

export async function adjustVenueUnitPrice(
    venue: VenueForAmounts,
    startDate: Date,
    repositories: {
        proposalRepository: Pick<ProposalRepositoryInterface, "monthlyRevenueAnalysis">;
        goalRepository: Pick<GoalRepositoryInterface, "findByVenueAndRevenue">;
    },
): Promise<AdjustedUnitPrice | null> {
    const catalogPrice = catalogUnitPrice(venue);
    if (catalogPrice == null) {
        return null;
    }

    let unitPrice = applyWallClockSeason(catalogPrice, venue.seasonalFee, startDate);
    const monthlyRevenue = await repositories.proposalRepository.monthlyRevenueAnalysis({
        venueId: venue.id,
        year: wallClockYear(startDate),
        month: wallClockMonth(startDate),
        approved: true,
    });

    if (!monthlyRevenue) {
        return { unitPrice, hasMonthlyRevenue: false };
    }

    const goal = await repositories.goalRepository.findByVenueAndRevenue({
        venueId: venue.id,
        monthlyRevenue,
        targetMonth: String(wallClockMonth(startDate)),
    });

    if (goal?.increasePercent) {
        unitPrice += (unitPrice * goal.increasePercent) / 100;
    }

    return { unitPrice, hasMonthlyRevenue: true };
}

export function effectivePricingModel(venue: VenueForAmounts, hasMonthlyRevenue: boolean) {
    return venue.pricingModel === "PER_PERSON_HOUR" && venue.pricePerPersonHour && hasMonthlyRevenue
        ? "PER_PERSON" : venue.pricingModel;
}

export function calcProposalAmounts(input: {
    venue: VenueForAmounts;
    unitPrice: number;
    hasMonthlyRevenue: boolean;
    startDate: Date;
    endDate: Date;
    guestNumber: number;
    services: number;
    nights?: number;
    exemptGuestCount?: number;
    halfGuestCount?: number;
    extraHourCourtesyQuantity?: number;
    previewExtras?: boolean;
    extraHourPriceCents?: number | null;
    clampExtraCourtesy?: boolean;
}): ProposalAmounts | null {
    const { venue, unitPrice, guestNumber, startDate, services } = input;
    const duration = calcEventDuration(input.startDate, input.endDate);
    const rawExtras = supportsGuestExemption(venue.pricingModel) && venue.standardEventDuration
        ? calcExtraHoursQty(duration, venue.standardEventDuration) : 0;
    const negotiatedExtraRate = input.extraHourPriceCents == null ? undefined : input.extraHourPriceCents / 100;
    if (negotiatedExtraRate !== undefined && (!Number.isInteger(input.extraHourPriceCents) || negotiatedExtraRate <= 0 || (!input.clampExtraCourtesy && rawExtras <= 0))) {
        throw new HttpBadRequestError("Ajuste o preço somente para uma linha com horas extras.");
    }
    const requestedCourtesy = input.extraHourCourtesyQuantity ?? 0;
    const extraCourtesy = input.clampExtraCourtesy ? Math.min(requestedCourtesy, rawExtras) : requestedCourtesy;
    if (!Number.isInteger(extraCourtesy) || extraCourtesy < 0 || extraCourtesy > rawExtras) {
        throw new HttpBadRequestError("Informe uma cortesia entre zero e as horas extras da locação.");
    }
    const { billableGuests } = validateGuestSplit(
        input.exemptGuestCount ?? 0,
        input.halfGuestCount ?? 0,
        guestNumber,
        venue.pricingModel,
    );

    const perPersonExtraRate = calcExtraHourPrice(billableGuests * unitPrice);
    const withExtras = (amounts: ProposalAmounts, automaticExtraHourPrice: number): ProposalAmounts => input.previewExtras || extraCourtesy > 0
        ? { ...amounts, extraHoursAvailable: rawExtras, extraHourCourtesyQuantity: extraCourtesy, automaticExtraHourPrice }
        : amounts;

    if ((venue.pricingModel === "PER_PERSON" && venue.pricePerPerson) ||
        (venue.pricingModel === "PER_PERSON_HOUR" && effectivePricingModel(venue, input.hasMonthlyRevenue) === "PER_PERSON")) {
        return withExtras(applyMinimum({
            basePrice: billableGuests * unitPrice,
            extraHoursQty: rawExtras - extraCourtesy,
            extraHourPrice: negotiatedExtraRate ?? perPersonExtraRate,
            venue,
            startDate,
            services,
        }), perPersonExtraRate);
    }

    if (venue.pricingModel === "PER_PERSON_HOUR" && venue.pricePerPersonHour) {
        const hourlyRate = billableGuests * unitPrice;
        const itemizeExtras = extraCourtesy > 0 || (negotiatedExtraRate !== undefined && rawExtras > 0);
        const basePrice = (itemizeExtras ? duration - rawExtras : duration) * hourlyRate;
        return withExtras(applyMinimum({
            basePrice,
            extraHoursQty: itemizeExtras ? rawExtras - extraCourtesy : 0,
            extraHourPrice: duration ? negotiatedExtraRate ?? hourlyRate : 0,
            services,
            venue,
            startDate,
        }), hourlyRate);
    }

    if (venue.pricingModel === "PER_DAY" && venue.pricePerDay) {
        return applyMinimum({
            basePrice: unitPrice * (input.nights ?? 1),
            extraHoursQty: 0,
            extraHourPrice: 0,
            services,
            venue,
            startDate,
        });
    }

    if (venue.pricingModel === "PER_PERSON_DAY" && venue.pricePerPersonDay) {
        return applyMinimum({
            basePrice: unitPrice * guestNumber * (input.nights ?? 1),
            extraHoursQty: 0,
            extraHourPrice: 0,
            services,
            venue,
            startDate,
        });
    }

    return null;
}

export function applyMinimum(input: {
    basePrice: number;
    extraHoursQty: number;
    extraHourPrice: number;
    services: number;
    venue: VenueForAmounts;
    startDate: Date;
}): ProposalAmounts {
    const total = input.basePrice + input.services + (input.extraHourPrice * input.extraHoursQty);
    const minimum = resolveVenueMinimumPrice(input.venue, input.startDate);

    if (minimum && total < minimum) {
        return {
            basePrice: minimum,
            extraHoursQty: 0,
            extraHourPrice: 0,
            totalAmount: minimum + input.services,
            minimumApplied: true,
        };
    }

    return {
        basePrice: input.basePrice,
        extraHoursQty: input.extraHoursQty,
        extraHourPrice: input.extraHourPrice,
        totalAmount: total,
        minimumApplied: false,
    };
}
