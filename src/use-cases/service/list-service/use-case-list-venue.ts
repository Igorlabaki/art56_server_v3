import { Service } from "@prisma/client";
import { countDistinctApprovedProposals } from "../../../functions/contracted-service-counts";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { ListServiceRequestQuerySchema } from "../../../zod/services/list-service-query-schema";
import { ServiceAuthorizer } from "../service-authorizer";

type ListedService = Omit<Service, "warnWhenTeamMissing"> & { contractedCount?: number; warnWhenTeamMissing?: boolean };

class ListServicesUseCase {
  constructor(
    private serviceRepository: ServiceRepositoryInterface,
    private authorizer: ServiceAuthorizer,
  ) { }

  async execute(query: ListServiceRequestQuerySchema, userId: string | null) {
    const serviceList = await this.serviceRepository.list(query);
    const canView = userId ? await this.authorizer.canView(userId, query.venueId) : false;
    const listed: ListedService[] | null = canView && serviceList
      ? await this.withCounts(query.venueId, serviceList)
      : serviceList?.map(({ warnWhenTeamMissing: _internal, ...service }) => service) ?? null;

    return {
      success: true,
      message: `Lista de servicos com ${listed?.length} items`,
      data: {
        serviceList: listed
      },
      count: listed?.length,
      type: "List"
    }
  }

  private async withCounts(venueId: string, services: Service[]): Promise<ListedService[]> {
    const links = await this.serviceRepository.listApprovedServiceLinks(venueId);
    const counts = countDistinctApprovedProposals(links);
    return services.map((service) => ({
      ...service,
      contractedCount: counts.get(service.id) ?? 0,
    }));
  }
}

export { ListServicesUseCase };
