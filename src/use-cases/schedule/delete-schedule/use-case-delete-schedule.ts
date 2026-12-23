import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { DeleteScheduleRequestParamSchema } from "../../../zod/schedule/delete-schedule-param-schema";
import { ScheduleRepositoryInterface } from "../../../repositories/interface/schedule-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access";

class DeleteScheduleUseCase {
    constructor(
        private scheduleRepository: ScheduleRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute({ scheduleId, proposalId }: DeleteScheduleRequestParamSchema) {
        const proposal = await resolveProposalForAccess(this.proposalRepository, proposalId, "DELETE /schedule/delete");
        const schedule = await this.scheduleRepository.getById(scheduleId)

        if (!schedule) {
            throw new HttpResourceNotFoundError("Programacao")
        }

        assertChildBelongsToProposal(schedule.proposalId, proposal.id, "DELETE /schedule/delete");

        const deletedSchedule = await this.scheduleRepository.delete(scheduleId)

        const formatedResponse = {
            success: true,
            message: `Convidado removido com sucesso`,
            data: {
                ...deletedSchedule
            },
            count: 1,
            type: "Schedule"
        }

        return formatedResponse
    }
}

export { DeleteScheduleUseCase }
