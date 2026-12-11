import { buildVisitStudy } from "../../../../functions/report-visit-study";
import { reportPeriodRange } from "../../../../functions/report-year-range";
import { DateEventRepositoryInterface } from "../../../../repositories/interface/data-event-repository-interface";
import { ProposalRepositoryInterface } from "../../../../repositories/interface/proposal-repository-interface";
import { ReportParams } from "../../../../zod/venue/report-params-schema";
import { ReportAuthorizer } from "../report-authorizer";
import { reportEnvelope } from "../report-query";

class GetVisitStudyReportUseCase {
    constructor(
        private dateEvents: Pick<DateEventRepositoryInterface, "visitStudyVisits">,
        private proposals: Pick<ProposalRepositoryInterface, "visitStudyLinked" | "visitStudyComparison">,
        private authorizer: Pick<ReportAuthorizer, "assert">,
        private now: () => Date = () => new Date(),
    ) {}

    async execute(userId: string | undefined, params: ReportParams) {
        await this.authorizer.assert(userId, params.venueId);
        const range = reportPeriodRange(params.year, params.month);
        const visits = await this.dateEvents.visitStudyVisits({ venueId: params.venueId, range });
        const proposalIds = [...new Set(visits.flatMap((visit) => {
            const proposalId = visit.proposalId?.trim();
            return proposalId ? [proposalId] : [];
        }))];
        const linked = proposalIds.length === 0
            ? []
            : await this.proposals.visitStudyLinked({ venueId: params.venueId, proposalIds });
        const comparison = await this.proposals.visitStudyComparison({ venueId: params.venueId, range });
        const data = buildVisitStudy({
            year: params.year,
            month: params.month,
            now: this.now(),
            visits,
            proposals: linked.map((row) => ({ id: row.id, approved: row.approved })),
            closings: linked.flatMap((row) => row.closings.map((closing) => ({
                proposalId: row.id,
                type: closing.type,
                createdAt: closing.createdAt,
            }))),
            comparison,
        });
        return reportEnvelope(data, "VisitStudyReport");
    }
}

export { GetVisitStudyReportUseCase };
