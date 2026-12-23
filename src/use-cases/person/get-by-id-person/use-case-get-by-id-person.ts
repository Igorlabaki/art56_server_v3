import { GetByIdPersonRequestParamSchema } from "../../../zod/person/get-by-id-person-param-schema";
import { PersonRepositoryInterface } from "../../../repositories/interface/person-repository-interface";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access";

class GetByIdPersonUseCase {
    constructor(
        private personRepository: PersonRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute({ personId, proposalId }: GetByIdPersonRequestParamSchema) {
        const proposal = await resolveProposalForAccess(this.proposalRepository, proposalId, "PUT /person/getById");
        const person = await this.personRepository.getById(personId)

        if (!person) {
            throw new HttpResourceNotFoundError("Convidado")
        }

        assertChildBelongsToProposal(person.proposalId, proposal.id, "PUT /person/getById");

        const formatedResponse = {
            success: true,
            message: `Convidado encontrado com sucesso`,
            data: {
                ...person
            },
            count: 1,
            type: "Person"
        }

        return formatedResponse
    }
}

export { GetByIdPersonUseCase }
