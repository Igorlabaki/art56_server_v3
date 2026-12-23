import { DeletePersonRequestParamSchema } from "../../../zod/person/delete-person-param-schema";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { PersonRepositoryInterface } from "../../../repositories/interface/person-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access";

class DeletePersonUseCase {
    constructor(
        private personRepository: PersonRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute({ personId, proposalId }: DeletePersonRequestParamSchema) {
        const proposal = await resolveProposalForAccess(this.proposalRepository, proposalId, "DELETE /person/delete");
        const person = await this.personRepository.getById(personId)

        if (!person) {
            throw new HttpResourceNotFoundError("Persono")
        }

        assertChildBelongsToProposal(person.proposalId, proposal.id, "DELETE /person/delete");

        const deletedPerson = await this.personRepository.delete(personId)

        const formatedResponse = {
            success: true,
            message: `Convidado removido com sucesso`,
            data: {
                ...deletedPerson
            },
            count: 1,
            type: "Person"
        }

        return formatedResponse
    }
}

export { DeletePersonUseCase }
