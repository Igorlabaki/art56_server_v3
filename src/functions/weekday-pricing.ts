import { PricingModel, Prisma, Venue } from "@prisma/client";

const DAY_MS = 86_400_000;

export const WEEKDAY_PRICING_LIMITS = {
    historicalMonths: 24,
    maturityDays: 30,
    minimumEvents: 24,
    minimumDates: 8,
};

export type WeekdayPricingPeriod = { gte: Date; lt: Date };
export type WeekdayPricingVenue = Pick<Venue, "pricingModel" | "pricePerDay" | "pricePerPerson"
    | "pricePerPersonDay" | "pricePerPersonHour">;

type Quote = { startDate: Date; createdAt: Date; converted: boolean };

function civilDate(instant: Date, timeZone: string) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(instant);
    const value = (part: string) => Number(parts.find(({ type }) => type === part)?.value);
    return new Date(Date.UTC(value("year"), value("month") - 1, value("day")));
}

export function weekdayPricingPeriods(
    year: number | undefined,
    month: number | "all" | undefined,
    now: Date,
    createdAt: Date,
    timeZone: string,
    historicalMonths = WEEKDAY_PRICING_LIMITS.historicalMonths,
) {
    const selectedPeriod = year === undefined || month === undefined ? null : month === "all"
        ? { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) }
        : { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)) };
    const today = civilDate(now, timeZone);
    const lt = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const earliest = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - historicalMonths, 1);
    const creationDay = civilDate(createdAt, timeZone);
    const creationTime = new Intl.DateTimeFormat("en-GB", {
        timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).format(createdAt);
    const firstFullDay = creationDay.getTime()
        + (creationTime === "00:00:00" && createdAt.getUTCMilliseconds() === 0 ? 0 : DAY_MS);
    const gte = new Date(Math.max(firstFullDay, earliest));
    return { selectedPeriod, recommendationPeriod: gte < lt ? { gte, lt } : null };
}

function weekday(date: Date) {
    return (date.getUTCDay() + 6) % 7;
}

function periodDates(period: WeekdayPricingPeriod | null) {
    return period && {
        startDate: period.gte.toISOString().slice(0, 10),
        endDateExclusive: period.lt.toISOString().slice(0, 10),
    };
}

// Compare exact ratios so a floating-point approximation cannot move a boundary.
function priceAdjustment(numerator: bigint, denominator: bigint) {
    const scaled = numerator * 20n;
    if (scaled <= denominator * 10n) return -15;
    if (scaled < denominator * 16n) return -8;
    if (scaled < denominator * 24n) return 0;
    if (scaled < denominator * 30n) return 8;
    return 15;
}

const baseFields = {
    PER_DAY: "pricePerDay",
    PER_PERSON: "pricePerPerson",
    PER_PERSON_DAY: "pricePerPersonDay",
    PER_PERSON_HOUR: "pricePerPersonHour",
} satisfies Record<Exclude<PricingModel, "TIERED">, keyof WeekdayPricingVenue>;

function cents(price: Prisma.Decimal, adjustment = 0) {
    const rounded = price.mul(100 + adjustment).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
    return Number.isSafeInteger(rounded) ? rounded : null;
}

export function buildWeekdayPricing({
    periods, events, historicalEvents, quotes, venue, now, limits = WEEKDAY_PRICING_LIMITS,
}: {
    periods: ReturnType<typeof weekdayPricingPeriods>;
    events: readonly Date[];
    historicalEvents: readonly Date[];
    quotes: readonly Quote[];
    venue: WeekdayPricingVenue;
    now: Date;
    limits?: typeof WEEKDAY_PRICING_LIMITS;
}) {
    const rows = Array.from({ length: 7 }, (_, index) => ({
        isoWeekday: index + 1, closedEvents: 0, recordedQuotes: 0,
        matureQuotes: 0, convertedMatureQuotes: 0, historicalClosedEvents: 0, historicalDates: 0,
    }));
    const { selectedPeriod, recommendationPeriod } = periods;
    if (recommendationPeriod) {
        for (let date = recommendationPeriod.gte.getTime(); date < recommendationPeriod.lt.getTime(); date += DAY_MS) {
            rows[weekday(new Date(date))].historicalDates++;
        }
    }
    for (const date of events) rows[weekday(date)].closedEvents++;
    for (const date of historicalEvents) rows[weekday(date)].historicalClosedEvents++;
    const matureBy = now.getTime() - limits.maturityDays * DAY_MS;
    for (const quote of quotes) {
        const row = rows[weekday(quote.startDate)];
        row.recordedQuotes++;
        if (quote.createdAt.getTime() <= matureBy) {
            row.matureQuotes++;
            if (quote.converted) row.convertedMatureQuotes++;
        }
    }

    const { pricingModel } = venue;
    const rawPrice = pricingModel === "TIERED" ? null : venue[baseFields[pricingModel]];
    const price = typeof rawPrice === "number" && Number.isFinite(rawPrice) && rawPrice > 0
        ? new Prisma.Decimal(rawPrice) : null;
    const basePriceInCents = price ? cents(price) : null;
    const commonDenominator = rows.reduce((product, row) => product * BigInt(row.historicalDates), 1n);
    const weights = rows.map(row => commonDenominator === 0n ? 0n
        : BigInt(row.historicalClosedEvents) * (commonDenominator / BigInt(row.historicalDates)));
    const totalWeight = weights.reduce((sum, value) => sum + value, 0n);

    return {
        selectedPeriod: periodDates(selectedPeriod),
        recommendationPeriod: periodDates(recommendationPeriod),
        denominatorBasis: "CALENDAR_DATES" as const,
        conversionMaturityDays: limits.maturityDays,
        minimumHistoricalEvents: limits.minimumEvents,
        minimumHistoricalDatesPerWeekday: limits.minimumDates,
        historicalClosedEvents: historicalEvents.length,
        pricingModel,
        basePriceInCents,
        currency: "BRL" as const,
        days: rows.map((row, index) => {
            const numerator = weights[index] * 7n;
            const enoughHistory = totalWeight > 0n && historicalEvents.length >= limits.minimumEvents
                && row.historicalDates >= limits.minimumDates;
            const adjustmentPercent = enoughHistory ? priceAdjustment(numerator, totalWeight) : null;
            const suggestedPriceInCents = price && basePriceInCents !== null && adjustmentPercent !== null
                ? cents(price, adjustmentPercent) : null;
            return {
                ...row,
                conversionRate: row.matureQuotes ? row.convertedMatureQuotes / row.matureQuotes : null,
                historicalEventsPerDate: row.historicalDates ? row.historicalClosedEvents / row.historicalDates : null,
                historicalIndex: totalWeight > 0n ? Number(numerator) / Number(totalWeight) : null,
                adjustmentPercent,
                suggestedPriceInCents,
                unavailableReason: adjustmentPercent === null ? "INSUFFICIENT_HISTORY" as const
                    : suggestedPriceInCents !== null ? null
                    : pricingModel === "TIERED" ? "TIER_REQUIRED" as const : "MISSING_BASE_PRICE" as const,
            };
        }),
    };
}
