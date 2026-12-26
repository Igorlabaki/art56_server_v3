import { ProposalType, RentalPricingUnit, SeasonalFee, VenueRentalCategory } from "@prisma/client";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpConflictError } from "../../errors/errors-type/htttp-conflict-error";
import { HttpForbiddenError } from "../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { catalogUnitPrice, ProposalAmounts, validateGuestSplit, VenueForAmounts } from "../../functions/proposal-amounts";
import { resolveMinimumPrice } from "../../functions/resolve-minimum-price";
import { isWallClockDayInRange, wallClockDateIsoFromDate, wallClockWeekdayEn } from "../../functions/wall-clock-datetime";
import prisma from "../../services/prisma-client";
import { CourtesyAuthorizer, EDIT_PROPOSAL_DENIAL } from "./proposal-quote-authorizer";

const DAY = 86_400_000;
const MINUTE = 60_000;
export type RentalPricingSnapshot = {
    version: number;
    categoryId: string;
    name: string;
    unit: RentalPricingUnit;
    stay: boolean;
    rateCents: number | null;
    quantity: number;
    adjustments: { name: string; percent: number }[];
    minimumCents: number | null;
    subtotalCents: number;
    negotiated?: boolean;
};

type RentalVenue = VenueForAmounts & {
    hasOvernightStay?: boolean;
    minimumNights?: number | null;
    maxGuest?: number | null;
};
type Period = { startDate: Date; endDate: Date; nights?: number };
type RentalContext = Period & {
    venue: RentalVenue;
    category: VenueRentalCategory;
    linked: boolean;
};
type RentalQuantity = { guestNumber: number; exemptGuestCount?: number; halfGuestCount?: number };
type RentalInput = RentalQuantity & {
    services: number;
    extraHourCourtesyQuantity?: number;
    extraHourPriceCents?: number | null;
};
export type RentalAmounts = ProposalAmounts & { rentalPricing: RentalPricingSnapshot };

export function rentalNights(start: Date, end: Date) {
    return (Date.parse(wallClockDateIsoFromDate(end)) - Date.parse(wallClockDateIsoFromDate(start))) / DAY;
}

export function rejectUnpublishedAnonymousRental(
    authUserId: string | null, rentalCategoryId: string | undefined, category: { publicEnabled: boolean } | null | undefined,
) {
    if (authUserId || !rentalCategoryId) return;
    if (!category?.publicEnabled) throw new HttpResourceNotFoundError("Categoria disponível");
}

export async function authorizeRentalCreation(
    venue: RentalVenue, categoryId: string | undefined, total: number, userId: string | null, authorizer?: CourtesyAuthorizer,
    implicit = false,
) {
    if (!categoryId && !implicit) return;
    if (!Number.isFinite(total) || total < 0) throw new HttpBadRequestError("Informe um total válido.");
    if ((implicit || venue.rentalCategoriesPublicEnabled) && total === 0) return;
    if (!userId || !authorizer) throw new HttpForbiddenError("Esta categoria requer acesso ao painel do espaço.");
    await authorizer.assert(userId, venue.id, EDIT_PROPOSAL_DENIAL, ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
}

export async function resolveRental(
    venue: RentalVenue, type: ProposalType, period: Period,
    categoryId?: string | null, allowFallback = false,
): Promise<RentalContext | null> {
    const id = categoryId || (allowFallback ? venue.legacyRentalCategoryId : null);
    if (!id) return null;
    const category = await prisma.venueRentalCategory.findFirst({ where: { id, venueId: venue.id, archivedAt: null } });
    if (!category) {
        if (categoryId) throw new HttpResourceNotFoundError("Categoria disponível");
        return null;
    }
    const linked = venue.legacyRentalCategoryId === id;
    const stay = linked ? Boolean(venue.hasOvernightStay) : category.stay;
    if (type !== category.proposalType || (period.nights !== undefined) !== stay) {
        if (!categoryId) return null;
        throw new HttpBadRequestError("O tipo ou o período do orçamento é incompatível com a categoria.");
    }
    validateRentalPeriod(period, category, stay ? venue.minimumNights ?? 1 : undefined);
    return { ...period, venue, category, linked };
}

export function validateRentalPeriod(period: Period, category: Pick<VenueRentalCategory, "weekdays" | "unit" | "minimumMinutes">, minimumNights?: number) {
    const { startDate, endDate, nights } = period;
    if (!(endDate > startDate)) throw new HttpBadRequestError("Confira o início e o fim da locação.");
    if (minimumNights !== undefined && (nights ?? 0) < minimumNights) {
        throw new HttpBadRequestError(`O espaço exige no mínimo ${minimumNights} noite(s).`);
    }
    const first = Date.parse(wallClockDateIsoFromDate(startDate));
    if (category.unit === "PER_HOUR" && endDate.getTime() > first + DAY) {
        throw new HttpBadRequestError("A locação por hora deve terminar até a meia-noite do mesmo dia.");
    }
    if ((endDate.getTime() - startDate.getTime()) / MINUTE < (category.minimumMinutes ?? 0)) {
        throw new HttpBadRequestError(`A categoria exige no mínimo ${category.minimumMinutes} minutos.`);
    }
    const days = new Set(category.weekdays.split(",").map(Number));
    const end = Math.min(endDate.getTime(), first + 7 * DAY);
    for (let stamp = first; stamp < end; stamp += DAY) {
        if (!days.has(new Date(stamp).getUTCDay())) {
            throw new HttpBadRequestError("A categoria não está disponível nos dias selecionados.");
        }
    }
}

export function rentalUnit(context: RentalContext | null) {
    return context ? (context.linked ? context.venue.pricingModel : context.category.unit) : null;
}

function rentalQuantity(context: RentalContext, unit: RentalPricingUnit, input: RentalQuantity) {
    const minutes = Math.round((context.endDate.getTime() - context.startDate.getTime()) / MINUTE);
    switch (unit) {
        case "PER_HOUR": return minutes;
        case "PER_DAY": return context.nights ?? 1;
        case "PER_PERSON_DAY": return input.guestNumber * (context.nights ?? 1);
        case "PER_PERSON_HOUR":
        case "PER_PERSON": {
            const { billableGuests } = validateGuestSplit(input.exemptGuestCount ?? 0, input.halfGuestCount ?? 0, input.guestNumber, unit);
            return unit === "PER_PERSON_HOUR" ? billableGuests * minutes / 60 : billableGuests;
        }
        default: return 1;
    }
}

function pricingSnapshot(context: RentalContext, input: RentalQuantity, basePrice: number, adjustments: RentalPricingSnapshot["adjustments"] = [],
    minimumCents: number | null = null): RentalPricingSnapshot {
    const unit = rentalUnit(context)!;
    const legacy = catalogUnitPrice(context.venue);
    return {
        version: 1, categoryId: context.category.id, name: context.category.name, unit,
        stay: context.nights !== undefined,
        rateCents: context.linked ? (legacy === null ? null : Math.round(legacy * 100)) : context.category.rateCents,
        quantity: rentalQuantity(context, unit, input), adjustments, minimumCents, subtotalCents: Math.round(basePrice * 100),
    };
}

export function rentalWrite(context: RentalContext | null, input: RentalQuantity, basePrice = 0, pricing?: RentalPricingSnapshot) {
    return context ? { rentalCategoryId: context.category.id, rentalPricing: pricing ?? pricingSnapshot(context, input, basePrice) } : {};
}

function applies(fee: SeasonalFee, date: Date) {
    return Boolean(fee.startDay && fee.endDay && isWallClockDayInRange(date, fee.startDay, fee.endDay)) ||
        Boolean(fee.affectedDays?.split(",").some((day) => day.trim().toLowerCase() === wallClockWeekdayEn(date) || day.trim() === "all"));
}

export function rentalUnitAdjustments(fees: SeasonalFee[], startDate: Date) {
    const adjustments = fees.filter((fee) => applies(fee, startDate))
        .map((fee) => ({ name: fee.title, percent: fee.type === "SURCHARGE" ? fee.fee : -fee.fee }));
    const percent = adjustments.reduce((sum, fee) => sum + fee.percent, 100);
    return { adjustments, percent };
}

export function calculateRentalAmounts(context: RentalContext, input: RentalInput,
    fees: SeasonalFee[], periods: { startDay: string; endDay: string; price: number }[]): RentalAmounts {
    const { category, startDate } = context;
    if (!Number.isInteger(input.guestNumber) || input.guestNumber < 1 || (context.venue.maxGuest && input.guestNumber > context.venue.maxGuest)) {
        throw new HttpBadRequestError("Informe uma quantidade de pessoas dentro da capacidade do espaço.");
    }
    if (input.extraHourCourtesyQuantity || input.extraHourPriceCents) {
        throw new HttpBadRequestError("A categoria cobra a locação em uma linha. Negocie o subtotal para ajustar seu valor.");
    }
    if ((input.exemptGuestCount || input.halfGuestCount) && category.unit !== "PER_PERSON" && category.unit !== "PER_PERSON_HOUR") {
        throw new HttpBadRequestError("Esta categoria não cobra a locação por pessoa.");
    }
    const { adjustments, percent } = rentalUnitAdjustments(fees, startDate);
    const quantity = rentalQuantity(context, category.unit, input);
    const subtotal = Math.round(category.rateCents * percent * quantity / (category.unit === "PER_HOUR" ? 6000 : 100));
    if (percent < 0 || !Number.isSafeInteger(subtotal)) throw new HttpBadRequestError("Confira os ajustes de preço desta categoria.");
    const minimum = Math.round(resolveMinimumPrice({ minimumPrice: (category.minimumCents ?? 0) / 100, periods, startDate }) * 100);
    const baseCents = Math.max(subtotal, minimum);
    const basePrice = baseCents / 100;
    return {
        basePrice, extraHoursQty: 0, extraHourPrice: 0, minimumApplied: baseCents > subtotal,
        totalAmount: (baseCents + Math.round(input.services * 100)) / 100,
        rentalPricing: pricingSnapshot(context, input, basePrice, adjustments, minimum || null),
    };
}

export async function quoteRental(context: RentalContext | null, input: RentalInput): Promise<RentalAmounts | null> {
    if (!context || context.linked) return null;
    const where = { venueId: context.venue.id, rentalCategoryId: context.category.id };
    const [fees, minimums] = await Promise.all([
        prisma.seasonalFee.findMany({ where, orderBy: { id: "asc" } }),
        prisma.minimumPricePeriod.findMany({ where }),
    ]);
    const current = await prisma.venueRentalCategory.findFirst({
        where: { id: context.category.id, venueId: context.venue.id, version: context.category.version, archivedAt: null },
        select: { id: true },
    });
    if (!current) {
        const error = new HttpConflictError("A tarifa da categoria mudou. Calcule novamente.");
        error.message = "A tarifa da categoria mudou. Calcule novamente.";
        throw error;
    }
    return calculateRentalAmounts(context, input, fees, minimums);
}

export function negotiatedRental(pricing: RentalPricingSnapshot | undefined, basePrice: number) {
    return pricing && { ...pricing, subtotalCents: Math.round(basePrice * 100), minimumCents: null, negotiated: true };
}
