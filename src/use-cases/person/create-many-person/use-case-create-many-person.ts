import { HttpStandartError } from "../../../errors/errors-type/htttp-standart-error";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { peopleWithinGuestCap } from "../../../functions/people-within-guest-cap";
import { CreateManyPersonSchema } from "../../../zod/person/create-many-person-params-schema";
import { PersonRepositoryInterface } from "../../../repositories/interface/person-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { SendAttendeceConfirmationEmailCase } from "../../email/send-attendence-confirmation-to-email/use-case-send-attendence-confirmation-to-email";
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access";

class CreateManyPersonUseCase {
  constructor(
    private personRepository: PersonRepositoryInterface,
    private proposalRepository: ProposalRepositoryInterface,
  ) {}

  async execute(params: CreateManyPersonSchema) {

    const proposal = await resolveProposalForAccess(this.proposalRepository, params[0]?.proposalId, "POST /person/createMany");

    for (const person of params) {
      const itemProposal = await resolveProposalForAccess(this.proposalRepository, person.proposalId, "POST /person/createMany");
      assertChildBelongsToProposal(itemProposal.id, proposal.id, "POST /person/createMany");
    }

    const savedGuestCount = proposal.personList.filter((item) => item.type === "GUEST").length;
    const toCreate = peopleWithinGuestCap({
      people: params.map((person) => ({ ...person, proposalId: proposal.id })),
      savedGuestCount,
      guestNumber: proposal.guestNumber,
    });

    if (toCreate.length === 0) {
      throw new HttpStandartError("Nao ha mais vaga na lista de convidados")
    }

    const personList = await this.personRepository.createMany(toCreate);

    if(!personList){
      throw new HttpBadRequestError("Convidado")
    }

/*     if(newPerson.type === "GUEST" && newPerson.email  && params.venueInfo){
      const sendAttendeceConfirmationEmailCase = new SendAttendeceConfirmationEmailCase();
      await sendAttendeceConfirmationEmailCase.execute({
        guest:{
          id: newPerson.id,
          name: newPerson.name,
          email: newPerson.email,
        },
        proposal:{
          proposalId: proposal.id,
          endDate: proposal.endDate,
          startDate: proposal.startDate,
          hostMessage: proposal?.hostMessage,
          clientName: proposal.completeClientName,
        },
        venue:{
          city: params.venueInfo.city,
          state: params.venueInfo.state,
          street: params.venueInfo.street,
          name: params.venueInfo.name,
          email: params.venueInfo.email,
          neighborhood: params.venueInfo.neighborhood,
          streetNumber: params.venueInfo.streetNumber,
        },
      })
    } */

    const formatedResponse = {
      success: true,
      message: `${personList.count} convidados foram cadastrados com sucesso"`,
      data:{
        personList: personList.list
      },
      count: personList.list.length,
      type: "Person"
  } 

  return formatedResponse
  }
}

export { CreateManyPersonUseCase };
