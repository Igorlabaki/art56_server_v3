import { UpdatePersonRequestParams } from "../../../zod/person/update-person-params-schema"
import { HttpConflictError } from "../../../errors/errors-type/htttp-conflict-error"
import { PersonRepositoryInterface } from "../../../repositories/interface/person-repository-interface"
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error"
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface"
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access"

class UpdatePersonUseCase {
    constructor(
        private personRepository: PersonRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute(param: UpdatePersonRequestParams) {
        const proposal = await resolveProposalForAccess(this.proposalRepository, param.proposalId, "PUT /person/update");
        const person = await this.personRepository.getById(param.personId)

        if (!person) {
            throw new HttpResourceNotFoundError("Persono")
        }

        assertChildBelongsToProposal(person.proposalId, proposal.id, "PUT /person/update");

        const updatedPerson = await this.personRepository.update(param)

        if (!updatedPerson) {
            throw new HttpConflictError("Convidado")
        }

        const formatedResponse = {
            success: true,
            message: `Convidado atualizado(a) com sucesso`,
            data: {
                ...updatedPerson
            },
            count: 1,
            type: "Person"
        }

        return formatedResponse
    }
}

export { UpdatePersonUseCase }
