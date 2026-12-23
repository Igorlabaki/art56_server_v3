import { GetByIdProposalSchema } from "../../../zod/proposal/get-by-id-proposal-params-schema";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { logPublicProposalAccessDenied, readPublicProposalKey } from "../../../functions/public-proposal-access";

class GetProposalByIdUseCase {
    constructor(private proposalRepository: ProposalRepositoryInterface) { }

    async execute(param: GetByIdProposalSchema) {
        const proposalKey = readPublicProposalKey(param.proposalId);
        if (!proposalKey) {
            logPublicProposalAccessDenied("GET /proposal/byId", "invalid-key");
            throw new HttpResourceNotFoundError("Orcamento");
        }

        const proposal = await this.proposalRepository.getById(proposalKey);

        if (!proposal) {
            logPublicProposalAccessDenied("GET /proposal/byId", "not-found");
            throw new HttpResourceNotFoundError("Orcamento");
        }

        const formatedResponse = {
            success: true,
            message: `Orcamento de ${proposal.completeClientName} encontrado com sucesso`,
            data: {
                ...proposal
            },
            count: 1,
            type: "Proposal"
        }



        return formatedResponse 
    }
}

export { GetProposalByIdUseCase }
