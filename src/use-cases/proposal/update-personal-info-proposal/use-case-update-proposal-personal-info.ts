import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { UpdatePersonalInfoProposalSchema } from "../../../zod/proposal/update-personal-info-proposal-params-schema";
import { logPublicProposalAccessDenied, readPublicProposalKey } from "../../../functions/public-proposal-access";

class UpdateProposalPersonalInfoUseCase {
    constructor(
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute(param: UpdatePersonalInfoProposalSchema) {
        const proposalKey = readPublicProposalKey(param.proposalId);
        if (!proposalKey) {
            logPublicProposalAccessDenied("PUT /proposal/updatePersonalInfo", "invalid-key");
            throw new HttpResourceNotFoundError("Orcamento");
        }

        const proposal = await this.proposalRepository.getById(proposalKey);

        if (!proposal) {
            logPublicProposalAccessDenied("PUT /proposal/updatePersonalInfo", "not-found");
            throw new HttpResourceNotFoundError("Orcamento");
        }

        const updatedProposal = await this.proposalRepository.updatePersonalInfo({
            ...param,
            proposalId: proposal.id,
        });

        if (!updatedProposal) {
            throw Error("Erro na conexao com o banco de dados")
        }

        const formatedResponse = {
            success: true,
            message: `Orcamento atualizado com sucesso`,
            data:{
                ...updatedProposal
            },
            count: 1,
            type: "Proposal"
        }

        return formatedResponse 
    }
}

export { UpdateProposalPersonalInfoUseCase }
