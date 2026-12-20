import { describe, expect, it } from "vitest";
import { readOptionalUserId } from "../../../middleware/ensureAuthenticate";
import { ServiceRepositoryInterface } from "../../../repositories/interface/service-repository-interface";
import { ServiceAuthorizer } from "../service-authorizer";
import { ListServicesUseCase } from "./use-case-list-venue";

type Link = {
  serviceId: string;
  proposalId: string;
  serviceVenueId: string;
  proposalVenueId: string;
  approved: boolean;
};

class FakeRepository implements ServiceRepositoryInterface {
  links: Link[] = [];

  async list({ venueId }: { venueId: string }) {
    return [
      { id: "limpeza", name: "Limpeza", venueId, warnWhenTeamMissing: true },
      { id: "led", name: "Painel de LED", venueId, warnWhenTeamMissing: false },
    ] as never;
  }

  async listApprovedServiceLinks(venueId: string) {
    return this.links
      .filter((link) => link.approved && link.proposalVenueId === venueId && link.serviceVenueId === venueId)
      .map(({ serviceId, proposalId }) => ({ serviceId, proposalId }));
  }

  async create() { return null; }
  async update() { return null; }
  async delete() { return null; }
  async getById() { return null; }
  async getByVenueId() { return []; }
  async getByName() { return null; }
  async listForQuote() { return []; }
}

function authorizer(permissionsByVenue: Record<string, string>) {
  return new ServiceAuthorizer(
    {
      getById: async ({ venueId }) => (
        venueId === "venue-a" || venueId === "venue-b" ? { organizationId: "org-1" } as never : null
      ),
    },
    {
      getUserVenuePermission: async ({ venueId }) => {
        const permissions = permissionsByVenue[venueId ?? ""];
        return permissions ? { permissions } as never : null;
      },
    },
  );
}

function useCase(permissions: Record<string, string>, links: Link[]) {
  const repository = new FakeRepository();
  repository.links = links;
  return new ListServicesUseCase(repository, authorizer(permissions));
}

const approved = (proposalId: string, serviceId = "limpeza", venueId = "venue-a"): Link => ({
  serviceId,
  proposalId,
  serviceVenueId: venueId,
  proposalVenueId: venueId,
  approved: true,
});

describe("listagem de servicos com contratacao", () => {
  it("conta duas aprovadas, ignora a em aberto e deixa zero no servico sem linha", async () => {
    const result = await useCase({ "venue-a": "VIEW_VENUE_SERVICES" }, [
      approved("p1"),
      approved("p2"),
      { ...approved("p3"), approved: false },
    ]).execute({ venueId: "venue-a" }, "user-1");

    const services = result.data.serviceList ?? [];
    expect(services.find((service) => service.id === "limpeza")?.contractedCount).toBe(2);
    expect(services.find((service) => service.id === "led")?.contractedCount).toBe(0);
    expect(services.map(service => service.warnWhenTeamMissing)).toEqual([true, false]);
  });

  it("duas linhas da mesma proposta contam uma vez", async () => {
    const result = await useCase({ "venue-a": "VIEW_VENUE_SERVICES" }, [
      approved("p1"),
      approved("p1"),
    ]).execute({ venueId: "venue-a" }, "user-1");

    expect(result.data.serviceList?.find((service) => service.id === "limpeza")?.contractedCount).toBe(1);
  });

  it("proposta ou servico de outro espaco contam zero", async () => {
    const result = await useCase({ "venue-a": "VIEW_VENUE_SERVICES" }, [
      { ...approved("p1"), proposalVenueId: "venue-b" },
      { ...approved("p2", "led"), serviceVenueId: "venue-b" },
    ]).execute({ venueId: "venue-a" }, "user-1");

    expect(result.data.serviceList?.map((service) => service.contractedCount)).toEqual([0, 0]);
  });

  it("omite o campo sem usuario, com permissao de outro espaco ou so de edicao", async () => {
    const links = [approved("p1")];
    const anonymous = await useCase({}, links).execute({ venueId: "venue-a" }, null);
    const otherVenue = await useCase({ "venue-b": "VIEW_VENUE_SERVICES" }, links).execute({ venueId: "venue-a" }, "user-1");
    const editor = await useCase({ "venue-a": "EDIT_VENUE_SERVICES" }, links).execute({ venueId: "venue-a" }, "user-1");

    for (const response of [anonymous, otherVenue, editor]) {
      expect(response.success).toBe(true);
      expect(response.data.serviceList?.every((service) => !("contractedCount" in service))).toBe(true);
      expect(response.data.serviceList?.every(service => !("warnWhenTeamMissing" in service))).toBe(true);
    }
    expect(readOptionalUserId({ headers: { authorization: "Bearer nao-e-jwt" } } as never)).toBeNull();
  });
});
