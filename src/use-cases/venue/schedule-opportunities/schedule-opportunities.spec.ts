import type { Prisma, PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ScheduleOpportunities, ScheduleOpportunityCursorExpired, scheduleOpportunityParams } from "./schedule-opportunities";

const now = new Date("2026-12-06T15:00:00.000Z");
const date = "2026-12-12";
const venueId = "8159e209-0057-4df3-ae72-855363c3b84e";
const params = { date, venueId, mode: "exact" as const };
const createdAt = new Date("2026-11-26T13:00:00.000Z");

function fixture() {
    const rows = Array.from({ length: 12 }, (_, index) => ({
        proposalId: `proposal-${String(index + 1).padStart(2, "0")}`,
        createdAt, requestedStart: new Date(date + "T13:00:00.000Z"), requestedEnd: new Date(date + "T19:00:00.000Z"),
        amountCents: 600_000n, eventCategory: "CORPORATE", type: "EVENT", guestNumber: 30,
        score: 90n, reviewPriority: 0n, distance: 0n, intention: 45n, recency: 20n, economic: 20n,
        priceReview: 0n, hoursReview: 0n, optionsReview: 0n,
    }));
    const query = vi.fn(async (sql: Prisma.Sql) => {
        const after = sql.values.find((value) => typeof value === "string" && value.startsWith("proposal-"));
        expect(sql.sql).toContain("ORDER BY reviewPriority ASC, score DESC, distance ASC, createdAt DESC, proposalId ASC");
        expect(sql.values[sql.values.length - 1]).toBe(6);
        return rows.filter((row) => !after || row.proposalId > (after as string)).slice(0, 6);
    });
    const permission = vi.fn().mockResolvedValue({ permissions: "VIEW_VENUE_CALENDAR,VIEW_VENUE_PROPOSALS,VIEW_PROPOSAL_INFO" });
    const occupied = vi.fn().mockResolvedValue(null);
    const db = {
        venue: { findUnique: vi.fn().mockResolvedValue({ organizationId: "org", maxGuest: 120, minimumPrice: 2500, openingHour: "10:00", closingHour: "22:00" }) },
        userVenuePermission: { findFirst: permission },
        dateEvent: { findFirst: occupied, fields: { startDate: "startDate" } },
        minimumPricePeriod: { findMany: vi.fn().mockResolvedValue([{ rentalCategoryId: null, price: 5000, startDay: "01/12", endDay: "31/12" }]) },
        $queryRaw: query,
    };
    return { useCase: new ScheduleOpportunities(db as unknown as PrismaClient, "test-secret"), permission, occupied, query };
}

describe("schedule opportunities", () => {
    it("returns tied rows in pages of 5/5/2 and sends only the projected card fields", async () => {
        const { useCase, query } = fixture();
        const first = await useCase.execute("user", params, now);
        const second = await useCase.execute("user", { ...params, cursor: first.nextCursor! }, now);
        const last = await useCase.execute("user", { ...params, cursor: second.nextCursor! }, now);
        expect([first.items.length, second.items.length, last.items.length]).toEqual([5, 5, 2]);
        expect(new Set([...first.items, ...second.items, ...last.items].map((item) => item.proposalId)).size).toBe(12);
        expect(last.nextCursor).toBeNull();
        expect(first.items[0]).toMatchObject({ amountCents: 600000, reasonCodes: ["EXACT_DATE", "RECENT_VISIT"] });
        expect(first.items[0]).not.toHaveProperty("score");
        expect(query.mock.calls[0][0].values).toContain(500000);
    });

    it("rejects invisible venues, insufficient permission and mismatched or expired cursors before ranking", async () => {
        const { useCase, permission, query } = fixture();
        permission.mockResolvedValueOnce(null);
        await expect(useCase.execute("outside", params, now)).rejects.toBeInstanceOf(HttpResourceNotFoundError);
        permission.mockResolvedValueOnce({ permissions: "VIEW_VENUE_CALENDAR,VIEW_VENUE_PROPOSALS" });
        await expect(useCase.execute("user", params, now)).rejects.toBeInstanceOf(HttpForbiddenError);
        const { nextCursor } = await useCase.execute("user", params, now);
        await expect(useCase.execute("outside", { ...params, cursor: nextCursor! }, now)).rejects.toBeInstanceOf(HttpBadRequestError);
        await expect(useCase.execute("user", { ...params, mode: "nearby", cursor: nextCursor! }, now)).rejects.toBeInstanceOf(HttpBadRequestError);
        await expect(useCase.execute("user", { ...params, cursor: nextCursor! + "A" }, now)).rejects.toBeInstanceOf(HttpBadRequestError);
        await expect(useCase.execute("user", { ...params, cursor: nextCursor! }, new Date(+now + 600000))).rejects.toBeInstanceOf(ScheduleOpportunityCursorExpired);
        expect(query).toHaveBeenCalledTimes(1);
    });

    it("rechecks a date that became occupied before the next page", async () => {
        const { useCase, occupied, query } = fixture();
        const { nextCursor } = await useCase.execute("user", params, now);
        occupied.mockResolvedValueOnce({ id: "new-event" });
        await expect(useCase.execute("user", { ...params, cursor: nextCursor! }, now)).resolves.toMatchObject({
            availability: "unavailable", items: [], nextCursor: null,
        });
        expect(query).toHaveBeenCalledTimes(1);
    });

    it("validates calendar days including leap years", () => {
        expect(scheduleOpportunityParams.safeParse({ venueId, date: "2026-02-29" }).success).toBe(false);
        expect(scheduleOpportunityParams.safeParse({ venueId, date: "2028-02-29" }).success).toBe(true);
    });
});
