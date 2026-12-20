import type { DateEvent, PrismaClient } from "@prisma/client";
import { preparationServicesFromLines, type PreparationLine } from "../../functions/event-service-preparation";
import { closingDateTypes } from "../../use-cases/partners/reconcile";
import type { ConfirmedAgendaService } from "../interface/data-event-repository-interface";

export async function readPersonalAgendaScales(
  db: Pick<PrismaClient, "eventServiceScale" | "proposalService">,
  venueId: string,
  userId: string,
  dates: Pick<DateEvent, "id" | "type" | "proposalId">[],
) {
  const result = new Map<string, ConfirmedAgendaService[]>();
  const proposalsByDate = new Map(dates.flatMap(({ id, type, proposalId }) =>
    proposalId && closingDateTypes.includes(type) ? [[id, proposalId] as const] : [],
  ));
  if (!proposalsByDate.size) return result;

  const scales = await db.eventServiceScale.findMany({
    where: {
      venueId,
      dateEventId: { in: [...proposalsByDate.keys()] },
      proposal: { venueId, approved: true },
      activeKey: { not: null },
      endedAt: null,
      confirmedAt: { not: null },
      contacts: { some: { contact: { venueId, type: "TEAM_MEMBER", linkedUserId: userId } } },
    },
    select: { dateEventId: true, proposalId: true, serviceId: true },
  });
  const eligible = scales.filter(({ dateEventId, proposalId }) => proposalsByDate.get(dateEventId) === proposalId);
  if (!eligible.length) return result;

  const lines = await db.proposalService.findMany({
    where: {
      proposalId: { in: [...new Set(eligible.map(({ proposalId }) => proposalId))] },
      serviceId: { in: [...new Set(eligible.map(({ serviceId }) => serviceId))] },
      service: { venueId },
    },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
    select: { proposalId: true, serviceId: true, serviceName: true, service: { select: { name: true } } },
  });
  const linesByProposal = new Map<string, PreparationLine[]>();
  for (const { proposalId, serviceId, serviceName, service } of lines) {
    const line = { serviceId, serviceName, catalogName: service.name };
    const group = linesByProposal.get(proposalId);
    if (group) group.push(line);
    else linesByProposal.set(proposalId, [line]);
  }
  const namesByProposal = new Map([...linesByProposal].map(([proposalId, group]) => [
    proposalId, new Map(preparationServicesFromLines(group).map(({ serviceId, name }) => [serviceId, name])),
  ]));

  const servicesByDate = new Map<string, Map<string, ConfirmedAgendaService>>();
  for (const { dateEventId, proposalId, serviceId } of eligible) {
    const name = namesByProposal.get(proposalId)?.get(serviceId);
    if (name === undefined) continue;
    let services = servicesByDate.get(dateEventId);
    if (!services) {
      services = new Map();
      servicesByDate.set(dateEventId, services);
    }
    services.set(serviceId, { serviceId, name: name || "Serviço" });
  }
  for (const [dateEventId, services] of servicesByDate) {
    result.set(dateEventId, [...services.values()].sort((a, b) =>
      a.name.localeCompare(b.name, "pt-BR") || a.serviceId.localeCompare(b.serviceId),
    ));
  }
  return result;
}
