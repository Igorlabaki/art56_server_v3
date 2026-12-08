import { PrismaUserVenuePermissionRepository } from "../../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { PrismaWeekdayPricingRepository } from "../../../repositories/in-prisma/weekday-pricing-in-prisma-repository";
import prismaClient from "../../../services/prisma-client";
import { VenuePriceAuthorizer } from "../../minimum-price-period/venue-price-authorizer";
import { GetWeekdayPricingController } from "./controller-get-weekday-pricing";
import { GetWeekdayPricingUseCase } from "./use-case-get-weekday-pricing";

export function getWeekdayPricingFactory() {
    return new GetWeekdayPricingController(new GetWeekdayPricingUseCase(
        new PrismaWeekdayPricingRepository(prismaClient),
        new VenuePriceAuthorizer(
            { getById: ({ venueId }) => prismaClient.venue.findUnique({
                where: { id: venueId },
                select: {
                    organizationId: true, createdAt: true, pricingModel: true, legacyRentalCategoryId: true,
                    pricePerDay: true, pricePerPerson: true, pricePerPersonDay: true, pricePerPersonHour: true,
                },
            }) },
            new PrismaUserVenuePermissionRepository(prismaClient),
        ),
        process.env.WEEKDAY_PRICING_TIME_ZONE || "America/Sao_Paulo",
    ));
}
