export interface RequiredCatalogService {
  id: string;
  name: string;
  price: number;
  pricingType: string;
  rpaRequired: boolean;
  rpaMinPeople: number | null;
}

export interface BackfillProposal {
  id: string;
  guestNumber: number;
  serviceIds: string[];
}

export interface RequiredServiceInsert {
  proposalId: string;
  serviceId: string;
  name: string;
  pricingType: string;
  unitPrice: number;
  quantity: number;
  courtesyQuantity: number;
  amount: number;
}

export function isGuestRequiredService(
  service: { rpaRequired: boolean; rpaMinPeople?: number | null },
  guestNumber: number,
) {
  return Boolean(service.rpaRequired && service.rpaMinPeople != null && guestNumber >= service.rpaMinPeople);
}

/** Linha ausente do servico obrigatorio para aquele numero de convidados. Nao mexe em servico que ja esta no orcamento. */
export function planRequiredServiceBackfill(
  proposals: BackfillProposal[],
  catalog: RequiredCatalogService[],
): RequiredServiceInsert[] {
  const inserts: RequiredServiceInsert[] = [];
  for (const proposal of proposals) {
    const present = new Set(proposal.serviceIds);
    for (const service of catalog) {
      if (!isGuestRequiredService(service, proposal.guestNumber) || present.has(service.id)) continue;
      inserts.push({
        proposalId: proposal.id,
        serviceId: service.id,
        name: service.name,
        pricingType: service.pricingType,
        unitPrice: service.price,
        quantity: 1,
        courtesyQuantity: 0,
        amount: service.price,
      });
    }
  }
  return inserts;
}
