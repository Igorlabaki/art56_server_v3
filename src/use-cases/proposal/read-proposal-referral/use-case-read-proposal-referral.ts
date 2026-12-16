import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { PARTNER_DENIED } from "../../../functions/partner-permissions";
import { ProposalReferralRead, ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";

export type ProposalReferralView = {
    referrer: ProposalReferralRead["referrer"];
    rateBps?: number;
    rateOrigin?: string;
    rateEstimated?: boolean;
};

export class ReadProposalReferralUseCase {
    constructor(private proposalRepository: Pick<ProposalRepositoryInterface, "readReferral">) {}

    async execute(input: {
        venueId: string;
        proposalId: string;
        includeOrigin: boolean;
        includeRate: boolean;
    }): Promise<ProposalReferralView> {
        if (!input.includeOrigin) throw new HttpForbiddenError(PARTNER_DENIED);
        const row = await this.proposalRepository.readReferral(input.venueId, input.proposalId);
        if (!row) throw new HttpResourceNotFoundError("Orcamento");
        if (!row.referrer) return { referrer: null };
        return {
            referrer: row.referrer,
            ...(input.includeRate && row.rateBps !== null ? { rateBps: row.rateBps } : {}),
            ...(input.includeRate && row.rateOrigin ? { rateOrigin: row.rateOrigin, rateEstimated: row.rateEstimated } : {}),
        };
    }
}
