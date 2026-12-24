import { Venue } from "@prisma/client";
import { HttpBadRequestError } from "../../../../errors/errors-type/htttp-bad-request-error";
import { buildSimulatorBaseline } from "../../../../functions/report-simulator-baseline";
import { resolveSimulatorPeriod, SimulatorPeriodError } from "../../../../functions/report-simulator-period";
import { ExpenseRepositoryInterface } from "../../../../repositories/interface/expense-repository-interface";
import { ProposalRepositoryInterface } from "../../../../repositories/interface/proposal-repository-interface";
import { UserVenuePermissionRepositoryInterface } from "../../../../repositories/interface/user-venue-permission-repository-interface";
import { SimulatorBaselineParams } from "../../../../zod/venue/simulator-baseline-params-schema";
import { ReportAuthorizer } from "../report-authorizer";
import { reportEnvelope } from "../report-query";

export interface SimulatorRentalCategoryRow {
    name: string;
    rateCents: number;
    unit: string;
    weekdays: string;
}

export interface SimulatorPriceSource {
    rentalCategories(venueId: string): Promise<SimulatorRentalCategoryRow[]>;
}

function grantedList(permissions: string | null | undefined): string[] {
    return (permissions ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

function catalogPrices(venue: Venue, categories: SimulatorRentalCategoryRow[], includeWeekday: boolean) {
    return {
        pricingModel: venue.pricingModel,
        minimumPrice: venue.minimumPrice,
        pricePerPerson: venue.pricePerPerson,
        pricePerDay: venue.pricePerDay,
        pricePerPersonDay: venue.pricePerPersonDay,
        pricePerPersonHour: venue.pricePerPersonHour,
        rentalCategories: categories.map((category) => ({
            name: category.name,
            rateCents: category.rateCents,
            unit: category.unit,
        })),
        weekday: includeWeekday
            ? categories.map((category) => ({
                name: category.name,
                weekdays: category.weekdays,
                rateCents: category.rateCents,
                unit: category.unit,
            }))
            : null,
    };
}

class GetSimulatorBaselineReportUseCase {
    constructor(
        private proposalRepository: Pick<ProposalRepositoryInterface, "simulatorBaselineRows">,
        private expenseRepository: Pick<ExpenseRepositoryInterface, "simulatorExpenseRows">,
        private priceSource: SimulatorPriceSource,
        private authorizer: Pick<ReportAuthorizer, "assert">,
        private permissionRepository: Pick<UserVenuePermissionRepositoryInterface, "getUserVenuePermission">,
        private now: () => Date = () => new Date(),
    ) {}

    async execute(userId: string | undefined, params: SimulatorBaselineParams) {
        const venue = await this.authorizer.assert(userId, params.venueId);

        let period;
        try {
            period = resolveSimulatorPeriod({
                ...params,
                now: this.now(),
                venueCreatedAt: venue.createdAt,
            });
        } catch (error) {
            if (error instanceof SimulatorPeriodError) {
                throw new HttpBadRequestError(error.message);
            }
            throw error;
        }

        const [proposals, expenses] = await Promise.all([
            this.proposalRepository.simulatorBaselineRows(params.venueId, { gte: period.gte, lt: period.lt }),
            this.expenseRepository.simulatorExpenseRows(params.venueId),
        ]);

        const baseline = buildSimulatorBaseline({
            ...params,
            now: this.now(),
            venueCreatedAt: venue.createdAt,
            proposals,
            expenses,
            maxGuest: venue.maxGuest,
        });

        const link = await this.permissionRepository.getUserVenuePermission({
            userId: userId!,
            organizationId: venue.organizationId,
            venueId: params.venueId,
        });
        const granted = grantedList(link?.permissions);
        const canSeePrices = granted.includes("VIEW_VENUE_PRICES");
        const canSeeWeekday = canSeePrices && granted.includes("VIEW_VENUE_INFO");

        let prices = null;
        if (canSeePrices) {
            const categories = await this.priceSource.rentalCategories(params.venueId);
            prices = catalogPrices(venue, categories, canSeeWeekday);
        } else {
            baseline.warnings.push("PRICES_OMITTED");
        }

        return reportEnvelope({ ...baseline, prices }, "SimulatorBaseline");
    }
}

export { GetSimulatorBaselineReportUseCase };
