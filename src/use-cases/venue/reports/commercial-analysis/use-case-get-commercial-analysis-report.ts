import { buildCommercialAnalysis, CommercialAnalysisRow } from "../../../../functions/report-commercial-analysis";
import { CommercialAnalysisReportRow, ProposalRepositoryInterface } from "../../../../repositories/interface/proposal-repository-interface";
import { ReportParams } from "../../../../zod/venue/report-params-schema";
import { ReportAuthorizer } from "../report-authorizer";
import { reportEnvelope } from "../report-query";

function toRow(row: CommercialAnalysisReportRow): CommercialAnalysisRow {
    return {
        startDate: row.startDate,
        endDate: row.endDate,
        createdAt: row.createdAt,
        approved: row.approved,
        totalAmount: row.totalAmount,
        basePrice: row.basePrice,
        guestNumber: row.guestNumber,
        eventCategory: row.eventCategory,
        trafficSource: row.trafficSource,
        discountPercent: row.discountPercent,
        discountAmount: row.discountAmount,
        type: row.type,
        proposalServices: row.proposalServices.map((line) => ({
            serviceId: line.serviceId,
            name: line.service.name,
            amount: line.amount,
            rpaRequired: line.service.rpaRequired,
            rpaMinPeople: line.service.rpaMinPeople,
        })),
    };
}

class GetCommercialAnalysisReportUseCase {
    constructor(
        private proposalRepository: Pick<ProposalRepositoryInterface, "commercialAnalysisRows">,
        private authorizer: Pick<ReportAuthorizer, "assert">,
    ) {}

    async execute(userId: string | undefined, params: ReportParams) {
        const venue = await this.authorizer.assert(userId, params.venueId);
        const rows = (await this.proposalRepository.commercialAnalysisRows(params.venueId, params.year)).map(toRow);
        return reportEnvelope(
            buildCommercialAnalysis(rows, rows, params.year, params.month ?? null, venue.maxGuest),
            "CommercialAnalysisReport",
        );
    }
}

export { GetCommercialAnalysisReportUseCase };
