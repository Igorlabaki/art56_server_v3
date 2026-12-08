import { buildWeekdayPricing, weekdayPricingPeriods, WeekdayPricingVenue } from "../../../functions/weekday-pricing";
import { PrismaWeekdayPricingRepository } from "../../../repositories/in-prisma/weekday-pricing-in-prisma-repository";
import { WeekdayPricingParams } from "../../../zod/venue/weekday-pricing-params-schema";
import { VenuePriceAuthorizer } from "../../minimum-price-period/venue-price-authorizer";
import { reportEnvelope } from "../reports/report-query";

export class GetWeekdayPricingUseCase {
    constructor(
        private readonly repository: Pick<PrismaWeekdayPricingRepository, "closedEvents" | "recordedQuotes">,
        private readonly authorizer: Pick<VenuePriceAuthorizer<WeekdayPricingVenue & {
            organizationId: string;
            createdAt: Date;
            legacyRentalCategoryId?: string | null;
        }>, "assert">,
        private readonly timeZone: string,
        private readonly now: () => Date = () => new Date(),
    ) {}

    async execute(userId: string | undefined, params: WeekdayPricingParams) {
        const { venueId, year, month } = params;
        const venue = await this.authorizer.assert(userId, venueId, "VIEW_VENUE_PRICES", "VIEW_VENUE_INFO");

        const now = this.now();
        const periods = weekdayPricingPeriods(year, month, now, venue.createdAt, this.timeZone);
        const { selectedPeriod, recommendationPeriod } = periods;
        const [events, historicalPeriodEvents, quotes] = await Promise.all([
            this.repository.closedEvents(venueId, periods.selectedPeriod, venue.legacyRentalCategoryId),
            selectedPeriod && recommendationPeriod ? this.repository.closedEvents(venueId, recommendationPeriod, venue.legacyRentalCategoryId) : [],
            this.repository.recordedQuotes(venueId, periods.selectedPeriod, venue.legacyRentalCategoryId),
        ]);
        const historicalEvents = !selectedPeriod && recommendationPeriod
            ? events.filter(date => date >= recommendationPeriod.gte && date < recommendationPeriod.lt)
            : historicalPeriodEvents;
        return reportEnvelope(buildWeekdayPricing({ periods, events, historicalEvents, quotes, venue, now }), "WeekdayPricing");
    }
}
