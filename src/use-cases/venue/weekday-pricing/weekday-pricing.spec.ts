import { describe, expect, it, vi } from "vitest";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpTokenError } from "../../../errors/errors-type/http-token-error";
import { weekdayPricingParamsSchema } from "../../../zod/venue/weekday-pricing-params-schema";
import { VenuePriceAuthorizer } from "../../minimum-price-period/venue-price-authorizer";
import { GetWeekdayPricingUseCase } from "./use-case-get-weekday-pricing";
import { PrismaWeekdayPricingRepository } from "../../../repositories/in-prisma/weekday-pricing-in-prisma-repository";
import type { PrismaClient } from "@prisma/client";

const params = { venueId: "venue-a", year: 2026, month: "all" as const };
const permissions = "VIEW_VENUE_INFO, VIEW_VENUE_PRICES";

function setup(access: string) {
    const repository = {
        closedEvents: vi.fn(async (): Promise<Date[]> => []),
        recordedQuotes: vi.fn(async (): Promise<{ startDate: Date; createdAt: Date; converted: boolean }[]> => []),
    };
    const permissionLookup = vi.fn(async ({ venueId, organizationId, userId }) =>
        venueId === "venue-a" && organizationId === "org-a" && userId === "user-a"
            ? { permissions: access } as never : null);
    const authorizer = new VenuePriceAuthorizer({
        getById: async () => ({
            organizationId: "org-a", createdAt: new Date("2020-01-01"),
            pricingModel: "PER_DAY" as const, pricePerDay: 5000, pricePerPerson: null,
            pricePerPersonDay: null, pricePerPersonHour: null,
        }),
    }, { getUserVenuePermission: permissionLookup });
    const useCase = new GetWeekdayPricingUseCase(repository, authorizer,
        "America/Sao_Paulo", () => new Date("2026-11-29T12:00:00Z"));
    return { useCase, repository, permissionLookup };
}

describe("weekday pricing access and input", () => {
    it("requires both permissions and an exact user/organization/venue binding before reading metrics", async () => {
        for (const access of ["VIEW_VENUE_INFO", "VIEW_VENUE_PRICES", "VIEW_VENUE_ANALYSIS"]) {
            const { useCase, repository } = setup(access);
            await expect(useCase.execute("user-a", params)).rejects.toBeInstanceOf(HttpForbiddenError);
            expect(repository.closedEvents).not.toHaveBeenCalled();
        }
        const { useCase, repository } = setup(permissions);
        await expect(useCase.execute(undefined, params)).rejects.toBeInstanceOf(HttpTokenError);
        await expect(useCase.execute("user-b", params)).rejects.toBeInstanceOf(HttpForbiddenError);
        await expect(useCase.execute("user-a", { ...params, venueId: "venue-b" })).rejects.toBeInstanceOf(HttpForbiddenError);
        expect(repository.recordedQuotes).not.toHaveBeenCalled();
    });

    it("serves an authorized venue without rollout configuration and returns seven zero rows", async () => {
        const { useCase, repository, permissionLookup } = setup(permissions);
        const result = await useCase.execute("user-a", { ...params, month: 12 });
        expect(permissionLookup).toHaveBeenCalledWith({ userId: "user-a", organizationId: "org-a", venueId: "venue-a" });
        expect(repository.closedEvents).toHaveBeenCalledWith("venue-a", { gte: new Date("2026-12-01"), lt: new Date("2027-01-01") }, undefined);
        expect(result.data.recommendationPeriod).toEqual({ startDate: "2024-11-01", endDateExclusive: "2026-11-01" });
        expect(result.data.days.map(day => day.isoWeekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(result.data.days[0]).toMatchObject({ closedEvents: 0, recordedQuotes: 0, adjustmentPercent: null });
    });

    it("aggregates without date filters while keeping the 24-month recommendation window", async () => {
        const { useCase, repository } = setup(permissions);
        const dates = ["2022-10-03", "2025-03-03", "2026-10-05", "2026-11-02"].map(value => new Date(value));
        repository.closedEvents.mockResolvedValue(dates);
        repository.recordedQuotes.mockResolvedValue(dates.map(startDate => ({
            startDate, createdAt: startDate, converted: true,
        })));
        const { data } = await useCase.execute("user-a", weekdayPricingParamsSchema.parse({ venueId: "venue-a" }));
        expect(repository.closedEvents.mock.calls).toEqual([["venue-a", null, undefined]]);
        expect(repository.recordedQuotes.mock.calls).toEqual([["venue-a", null, undefined]]);
        expect(data.selectedPeriod).toBeNull();
        expect(data.recommendationPeriod).toEqual({ startDate: "2024-11-01", endDateExclusive: "2026-11-01" });
        expect(data.days[0]).toMatchObject({
            closedEvents: 4, recordedQuotes: 4, matureQuotes: 3, convertedMatureQuotes: 3, historicalClosedEvents: 2,
        });
    });

    it("accepts no filters or a complete, strictly validated legacy filter", () => {
        expect(weekdayPricingParamsSchema.safeParse({ venueId: "venue-a" }).success).toBe(true);
        expect(weekdayPricingParamsSchema.safeParse({ venueId: "venue-a", month: "all" }).success).toBe(false);
        expect(weekdayPricingParamsSchema.parse({ venueId: "venue-a", year: "2026", month: "12" }).month).toBe(12);
        for (const month of [undefined, "", "01", "13", ["1"], "1x"]) {
            expect(weekdayPricingParamsSchema.safeParse({ venueId: "venue-a", year: "2026", month }).success).toBe(false);
        }
        expect(weekdayPricingParamsSchema.safeParse({ venueId: "venue-a", year: "2026.5", month: "all" }).success).toBe(false);
    });
});

describe("weekday pricing Prisma query", () => {
    it("scopes both sides of each relation and counts a converted quote once", async () => {
        const friday = new Date("2026-10-30T23:59:00Z");
        const saturday = new Date("2026-10-31T00:01:00Z");
        const period = { gte: new Date("2026-10-01"), lt: new Date("2026-11-01") };
        const events = vi.fn(async () => [{ startDate: saturday }, { startDate: saturday }]);
        const proposals = vi.fn(async () => [
            { startDate: friday, createdAt: period.gte, approved: true, _count: { dateEvents: 2 } },
            { startDate: friday, createdAt: period.gte, approved: false, _count: { dateEvents: 2 } },
        ]);
        const repository = new PrismaWeekdayPricingRepository({
            dateEvent: { findMany: events }, proposal: { findMany: proposals },
        } as unknown as PrismaClient);
        expect(await repository.closedEvents("venue-a", period, "default-rental")).toEqual([saturday, saturday]);
        const OR = [{ rentalCategoryId: null }, { rentalCategoryId: "default-rental" }];
        expect(events).toHaveBeenCalledWith({
            where: { venueId: "venue-a", type: "EVENT", startDate: period, proposal: { venueId: "venue-a", approved: true, OR } },
            select: { startDate: true },
        });
        expect((await repository.recordedQuotes("venue-a", period, "default-rental")).map(quote => quote.converted)).toEqual([true, false]);
        expect(proposals).toHaveBeenCalledWith({
            where: { venueId: "venue-a", type: "EVENT", startDate: period, OR },
            select: {
                startDate: true, createdAt: true, approved: true,
                _count: { select: { dateEvents: { where: { venueId: "venue-a", type: "EVENT" } } } },
            },
        });
    });
});
