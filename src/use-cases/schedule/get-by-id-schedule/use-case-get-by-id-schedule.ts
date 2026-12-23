import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { GetByIdScheduleRequestParamSchema } from "../../../zod/schedule/get-by-id-schedule-param-schema";
import { ScheduleRepositoryInterface } from "../../../repositories/interface/schedule-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access";

class GetByIdScheduleUseCase {
    constructor(
        private scheduleRepository: ScheduleRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute({ scheduleId, proposalId }: GetByIdScheduleRequestParamSchema) {
        const proposal = await resolveProposalForAccess(this.proposalRepository, proposalId, "GET /schedule/getById");
        const schedule = await this.scheduleRepository.getById(scheduleId)

        if (!schedule) {
            throw new HttpResourceNotFoundError("Programacao")
        }

        assertChildBelongsToProposal(schedule.proposalId, proposal.id, "GET /schedule/getById");

        const formatedResponse = {
            success: true,
            message: `Programacao encontrada com sucesso`,
            data: {
                ...schedule
            },
            count: 1,
            type: "Schedule"
        }

        return formatedResponse
    }
}

export { GetByIdScheduleUseCase }
