import { ListPersonRequestQuerySchema } from "../../../zod/person/list-person-query-schema";
import { PersonRepositoryInterface } from "../../../repositories/interface/person-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { resolveProposalForAccess } from "../../../functions/public-proposal-access";

class ListWebPersonsUseCase {
  constructor(private personRepository: PersonRepositoryInterface,private proposalRepository: ProposalRepositoryInterface) { }

  async execute(query: ListPersonRequestQuerySchema) {
    const proposal = await resolveProposalForAccess(this.proposalRepository, query.proposalId, "GET /person/list");
    const personList = await this.personRepository.list({ ...query, proposalId: proposal.id });

    const formatedResponse = {
      success: true,
      message: `Lista de convidados com ${personList?.length} items`,
      data: {
        proposal: {
          id: proposal.id,
          guestNumber: proposal.guestNumber,
          completeClientName: proposal.completeClientName,
        },
        personList: personList
      },
      count: personList?.length,
      type: "List"
    }

    return formatedResponse;
  }
}

export { ListWebPersonsUseCase };
