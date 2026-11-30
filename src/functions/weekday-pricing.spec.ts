import { describe, expect, it } from "vitest";
import { buildWeekdayPricing, weekdayPricingPeriods, WeekdayPricingVenue } from "./weekday-pricing";

const now = new Date("2026-11-01T02:59:00Z");
const venue: WeekdayPricingVenue = {
    pricingModel: "PER_DAY", pricePerDay: 5000, pricePerPerson: 125.005,
    pricePerPersonDay: 225.005, pricePerPersonHour: 325.005,
};
// 2025-09-01 was a Monday. These 56 dates contain eight of each weekday.
const historicalStart = new Date("2025-09-01");
const periods = {
    selectedPeriod: { gte: new Date("2026-10-01"), lt: new Date("2026-11-01") },
    recommendationPeriod: { gte: historicalStart, lt: new Date("2025-10-27") },
};
const history = (counts: number[]) => counts.flatMap((count, weekday) =>
    Array.from({ length: count }, () => new Date(Date.UTC(2025, 8, 1 + weekday))));
const calculate = (counts: number[], priceVenue = venue) => buildWeekdayPricing({
    periods, events: [], historicalEvents: history(counts), quotes: [], venue: priceVenue, now,
});

describe("weekday pricing", () => {
    it("uses civil month boundaries, includes leap day and omits partial creation days", () => {
        const dates = weekdayPricingPeriods(2024, 2, now, new Date("2026-08-24T15:00:00Z"), "America/Sao_Paulo");
        expect(dates.selectedPeriod).toEqual({ gte: new Date("2024-02-01"), lt: new Date("2024-03-01") });
        expect(dates.recommendationPeriod).toEqual({ gte: new Date("2026-08-25"), lt: new Date("2026-10-01") });
        const next = weekdayPricingPeriods(2026, "all", new Date("2026-11-01T03:00:00Z"),
            new Date("2026-10-04T03:00:00Z"), "America/Sao_Paulo");
        expect(next.selectedPeriod?.lt).toEqual(new Date("2027-01-01"));
        expect(next.recommendationPeriod).toEqual({ gte: new Date("2026-10-04"), lt: new Date("2026-11-01") });
    });

    it("classifies exact index boundaries and retains zero days in the mean", () => {
        const result = calculate([5, 8, 12, 15, 0, 9, 21]);
        expect(result.days.slice(0, 5).map(day => day.historicalIndex)).toEqual([0.5, 0.8, 1.2, 1.5, 0]);
        expect(result.days.map(day => day.adjustmentPercent)).toEqual([-15, 0, 8, 15, -15, 0, 15]);
        expect(result.days[3].suggestedPriceInCents).toBe(575000);
        expect(calculate([0, 4, 0, 0, 0, 19, 0]).days[5]).toMatchObject({
            adjustmentPercent: null, unavailableReason: "INSUFFICIENT_HISTORY",
        });
        expect(calculate([0, 0, 0, 0, 0, 0, 0]).days[0].historicalIndex).toBeNull();
    });

    it("counts actual calendar occurrences and requires eight dates per row", () => {
        const result = buildWeekdayPricing({
            periods: { ...periods, recommendationPeriod: { gte: historicalStart, lt: new Date("2025-10-21") } },
            events: [], historicalEvents: history([10, 0, 0, 0, 0, 15, 0]), quotes: [], venue, now,
        });
        expect(result.days[0]).toMatchObject({ historicalDates: 8, historicalEventsPerDate: 1.25, adjustmentPercent: 15 });
        expect(result.days[5]).toMatchObject({ historicalDates: 7, adjustmentPercent: null });
        expect(result.days[5].historicalEventsPerDate).toBe(15 / 7);
    });

    it("attributes conversion to the quote and excludes recent quotes from its denominator", () => {
        const mature = new Date(now.getTime() - 30 * 86_400_000);
        const result = buildWeekdayPricing({
            periods, historicalEvents: [], venue, now,
            events: [new Date("2026-10-31T23:59:00Z")],
            quotes: [
                { startDate: new Date("2026-10-30"), createdAt: mature, converted: true },
                { startDate: new Date("2026-10-30"), createdAt: new Date(mature.getTime() + 1), converted: true },
                { startDate: new Date("2026-10-31"), createdAt: mature, converted: false },
            ],
        });
        expect(result.days[4]).toMatchObject({ recordedQuotes: 2, matureQuotes: 1, convertedMatureQuotes: 1, conversionRate: 1 });
        expect(result.days[5]).toMatchObject({ closedEvents: 1, conversionRate: 0 });
        expect(result.days[6].conversionRate).toBeNull();
    });

    it.each([
        ["PER_DAY", 500000], ["PER_PERSON", 12501], ["PER_PERSON_DAY", 22501], ["PER_PERSON_HOUR", 32501],
    ] as const)("selects and rounds the %s base", (pricingModel, basePriceInCents) => {
        const result = calculate([5, 8, 12, 15, 0, 9, 21], { ...venue, pricingModel });
        expect(result.basePriceInCents).toBe(basePriceInCents);
        expect(result.days[1].suggestedPriceInCents).toBe(basePriceInCents);
    });

    it("keeps adjustments for tiered and invalid bases", () => {
        const counts = [5, 8, 12, 15, 0, 9, 21];
        expect(calculate(counts, { ...venue, pricingModel: "TIERED" }).days[3]).toMatchObject({
            adjustmentPercent: 15, suggestedPriceInCents: null, unavailableReason: "TIER_REQUIRED",
        });
        expect(calculate(counts, { ...venue, pricePerDay: Infinity }).days[3]).toMatchObject({
            adjustmentPercent: 15, suggestedPriceInCents: null, unavailableReason: "MISSING_BASE_PRICE",
        });
    });
});
