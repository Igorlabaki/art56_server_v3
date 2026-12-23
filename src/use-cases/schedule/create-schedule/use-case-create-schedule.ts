import { transformDate } from "../../../functions/transform-date";
import { wallClockDateIsoFromDate } from "../../../functions/wall-clock-datetime";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { CreateScheduleRequestParams } from "../../../zod/schedule/create-schedule-params-schema";
import { ScheduleRepositoryInterface } from "../../../repositories/interface/schedule-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { resolveProposalForAccess } from "../../../functions/public-proposal-access";

class CreateScheduleUseCase {
  constructor(
    private scheduleRepository: ScheduleRepositoryInterface,
    private proposalRepository: ProposalRepositoryInterface,
  ) {}

  async execute(params: CreateScheduleRequestParams) {
    const { endHour,startHour,...rest} = params
    const proposal = await resolveProposalForAccess(this.proposalRepository, params.proposalId, "POST /schedule/create");

    const { startDate, endDate } = transformDate({ date: wallClockDateIsoFromDate(proposal.startDate), endHour: params.endHour, startHour: params.startHour })

    const newSchedule = await this.scheduleRepository.create({
      ...rest,
      proposalId: proposal.id,
      endHour: endDate,
      startHour: startDate,
    });

    if(!newSchedule){
      throw new HttpBadRequestError("Programacao")
    }

    const formatedResponse = {
      success: true,
      message: "Programacao foi criada com sucesso",
      data: {
         ...newSchedule
      },
      count: 1,
      type: "Schedule"
  } 

  return formatedResponse
  }
}

export { CreateScheduleUseCase };
