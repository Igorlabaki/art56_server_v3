import { Service } from "@prisma/client";
import { countDistinctApprovedProposals } from "../../../functions/contracted-service-counts";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { ListServiceRequestQuerySchema } from "../../../zod/services/list-service-query-schema";
import { ServiceAuthorizer } from "../service-authorizer";
import { publicServiceComposition } from "../../../functions/service-menu";
import { catalogServiceVersion } from "../../../functions/service-catalog-version";

type ListedService = Omit<Service, "warnWhenTeamMissing"> & { contractedCount?: number; warnWhenTeamMissing?: boolean; version?: string };

class ListServicesUseCase {
  constructor(
    private serviceRepository: ServiceRepositoryInterface,
    private authorizer: ServiceAuthorizer,
  ) { }

  async execute(query: ListServiceRequestQuerySchema, userId: string | null) {
    const serviceList = await this.serviceRepository.list(query);
    const permissions = await this.authorizer.catalogPermissions(userId ?? undefined, query.venueId);
    const canView = permissions.includes("VIEW_VENUE_SERVICES");
    const canEdit = permissions.includes("EDIT_VENUE_SERVICES");
    const listed: ListedService[] | null = canView && serviceList
      ? await this.withCounts(query.venueId, serviceList)
      : serviceList?.map((source) => {
        const { warnWhenTeamMissing: _internal, menu, gallery, ...service } = source;
        if (canEdit) return { ...service, menu, gallery, version: catalogServiceVersion(source) };
        const visible = publicServiceComposition(menu, gallery);
        return { ...service, menu: visible.menu ?? null, gallery: visible.gallery ?? null };
      }) ?? null;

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
      version: catalogServiceVersion(service),
      contractedCount: counts.get(service.id) ?? 0,
    }));
  }
}

export { ListServicesUseCase };
