import { ListScheduleRequestQuerySchema } from "../../../zod/schedule/list-schedule-query-schema";
import { ScheduleRepositoryInterface } from "../../../repositories/interface/schedule-repository-interface";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { resolveProposalForAccess } from "../../../functions/public-proposal-access";

class ListSchedulesUseCase {
  constructor(
    private scheduleRepository: ScheduleRepositoryInterface,
    private proposalRepository: ProposalRepositoryInterface,
  ) { }

  async execute(query: ListScheduleRequestQuerySchema) {
    const proposal = await resolveProposalForAccess(this.proposalRepository, query.proposalId, "GET /schedule/list");
    const scheduleList = await this.scheduleRepository.list({ ...query, proposalId: proposal.id });

    const formatedResponse = {
      success: true,
      message: `Lista de convidados com ${scheduleList?.length} items`,
      data: {
        scheduleList: scheduleList
      },
      count: scheduleList?.length,
      type: "List"
    }

    return formatedResponse;
  }
}

export { ListSchedulesUseCase };
