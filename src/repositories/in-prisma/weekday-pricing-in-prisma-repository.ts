import { PrismaClient } from "@prisma/client";
import { WeekdayPricingPeriod } from "../../functions/weekday-pricing";

function currentPricingCategories(linked?: string | null) {
    return [{ rentalCategoryId: null }, ...(linked ? [{ rentalCategoryId: linked }] : [])];
}

export class PrismaWeekdayPricingRepository {
    constructor(private readonly prisma: PrismaClient) {}

    async closedEvents(venueId: string, period: WeekdayPricingPeriod | null, linked?: string | null) {
        const OR = currentPricingCategories(linked);
        const rows = await this.prisma.dateEvent.findMany({
            where: { venueId, type: "EVENT", ...(period && { startDate: period }), proposal: { venueId, approved: true, OR } },
            select: { startDate: true },
        });
        return rows.map(row => row.startDate);
    }

    async recordedQuotes(venueId: string, period: WeekdayPricingPeriod | null, linked?: string | null) {
        const OR = currentPricingCategories(linked);
        const quotes = await this.prisma.proposal.findMany({
            where: { venueId, type: "EVENT", OR, ...(period && { startDate: period }) },
            select: {
                startDate: true, createdAt: true, approved: true,
                _count: { select: { dateEvents: { where: { venueId, type: "EVENT" } } } },
            },
        });
        return quotes.map(({ startDate, createdAt, approved, _count }) => ({
            startDate, createdAt, converted: approved && _count.dateEvents > 0,
        }));
    }
}
