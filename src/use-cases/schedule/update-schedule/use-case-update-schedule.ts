import { transformDate } from "../../../functions/transform-date";
import { wallClockDateIsoFromDate } from "../../../functions/wall-clock-datetime";
import { HttpConflictError } from "../../../errors/errors-type/htttp-conflict-error";
import { UpdateScheduleRequestParams } from "../../../zod/schedule/update-schedule-params-schema";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ScheduleRepositoryInterface } from "../../../repositories/interface/schedule-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { assertChildBelongsToProposal, resolveProposalForAccess } from "../../../functions/public-proposal-access";

class UpdateScheduleUseCase {
    constructor(
        private scheduleRepository: ScheduleRepositoryInterface,
        private proposalRepository: ProposalRepositoryInterface,
    ) { }

    async execute(param: UpdateScheduleRequestParams) {
        const { scheduleId, proposalId, data } = param
        const { endHour, startHour, ...rest } = data
        const proposal = await resolveProposalForAccess(this.proposalRepository, proposalId, "PUT /schedule/update");
        const schedule = await this.scheduleRepository.getById(scheduleId)

        if (!schedule) {
            throw new HttpResourceNotFoundError("Programacao")
        }

        assertChildBelongsToProposal(schedule.proposalId, proposal.id, "PUT /schedule/update");

        const { startDate, endDate } = transformDate({ date: wallClockDateIsoFromDate(proposal.startDate), endHour: endHour, startHour: startHour })

        const updatedSchedule = await this.scheduleRepository.update({
            scheduleId,
            data: {
                ...rest,
                endHour: endDate,
                startHour: startDate
            }
        })

        if (!updatedSchedule) {
            throw new HttpConflictError("Programacao")
        }

        const formatedResponse = {
            success: true,
            message: `Programacao atualizada com sucesso`,
            data: {
                ...updatedSchedule
            },
            count: 1,
            type: "Schedule"
        }

        return formatedResponse
    }
}

export { UpdateScheduleUseCase }
