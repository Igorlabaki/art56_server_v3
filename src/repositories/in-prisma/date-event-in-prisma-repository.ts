import { Prisma, PrismaClient, DateEvent } from "@prisma/client";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttDateEventAvailableError } from "../../errors/errors-type/http-date-not-available-error";
import { assertProposalOptionClosure } from "../../functions/assert-proposal-option-closure";
import { closingDateTypes, reconcileAgendaObligation } from "../../use-cases/partners/reconcile";
import { CreateDateEventDbSchema } from "../../zod/dataEvent/create-date-event-db-schema";
import { DateEventListDetails, DateEventRepositoryInterface, OccupancyReportRow, OccupancyRowsQuery, ValidateDateParam, VisitStudyVisitRow, VisitStudyVisitsQuery } from "../interface/data-event-repository-interface";
import { ListDateEventRequestQuerySchema } from "../../zod/dataEvent/list-date-event-query-schema";
import { UpdateDateEventDbSchema } from "../../zod/dataEvent/update-date-event-db-schema";
import { auditRequestActorId } from "../../use-cases/venue-audit/proposal-audit";
import { appendVenueAudit } from "../../use-cases/venue-audit/store";
import { readPersonalAgendaScales } from "./read-personal-agenda-scales";
import { reconcilePendingReview } from "../../use-cases/event-reviews/workflow";

async function recordDateEvent(db: Prisma.TransactionClient, before: DateEvent | null, after: DateEvent | null) {
  const actorId = auditRequestActorId();
  const event = after ?? before;
  if (!actorId || !event) return;
  const changes = [
    { field: "startDate", before: before?.startDate.toISOString() ?? null, after: after?.startDate.toISOString() ?? null },
    { field: "endDate", before: before?.endDate.toISOString() ?? null, after: after?.endDate.toISOString() ?? null },
    { field: "type", before: before?.type ?? null, after: after?.type ?? null },
    { field: "proposalId", before: before?.proposalId ?? null, after: after?.proposalId ?? null },
  ].filter((change) => change.before !== change.after);
  if (!changes.length) return;
  await appendVenueAudit(db, {
    venueId: event.venueId, actorId, category: "AGENDA", origin: "PANEL",
    action: !before ? "DATE_CREATED" : !after ? "DATE_DELETED" : "DATE_UPDATED",
    resourceType: "DATE_EVENT", resourceId: event.id, changes,
  });
}

export class PrismaDateEventRepository implements DateEventRepositoryInterface {

  constructor(private readonly prisma: PrismaClient) { }

  async create({ data, venueId, proposalId }: CreateDateEventDbSchema): Promise<DateEvent | null> {
    return this.prisma.$transaction(async (db) => {
      await db.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
      await this.assertAvailable(db, { venueId, startDate: data.startDate, endDate: data.endDate });
      if (proposalId && data.type !== "VISIT") await this.checkProposal(db, proposalId, venueId, data);
      const event = await db.dateEvent.create({ data: { ...data, venueId, proposalId } });
      if (proposalId) await this.syncClosure(db, venueId, proposalId);
      await recordDateEvent(db, null, event);
      return event;
    });
  }

  private async syncClosure(db: Prisma.TransactionClient, venueId: string, proposalId: string, rescheduled = false) {
    const other = await db.dateEvent.findFirst({
      where: { venueId, proposalId, type: { in: closingDateTypes } },
      select: { id: true },
    });
    await db.proposal.update({ where: { id: proposalId }, data: { approved: Boolean(other) } });
    await reconcilePendingReview(db, proposalId, "PERIOD_CHANGED");
    await reconcileAgendaObligation(db, { venueId, proposalId, rescheduled });
  }

  checkAvailability(params: ValidateDateParam): Promise<DateEvent | null> {
    return this.findOverlap(this.prisma, params);
  }

  private async assertAvailable(db: Prisma.TransactionClient, period: ValidateDateParam) {
    if (!(period.endDate > period.startDate)) throw new HttpBadRequestError("O fim deve ser posterior ao início.");
    if (await this.findOverlap(db, period)) throw new HttDateEventAvailableError();
  }

  private async checkProposal(db: Prisma.TransactionClient, proposalId: string, venueId: string,
    { startDate, endDate, type }: Pick<DateEvent, "startDate" | "endDate" | "type">) {
    await db.$queryRaw`SELECT id FROM proposal WHERE id = ${proposalId} AND venueId = ${venueId} FOR UPDATE`;
    const proposal = await db.proposal.findFirst({ where: { id: proposalId, venueId }, include: { optionSet: true } });
    if (!proposal) throw new HttpBadRequestError("O orçamento pertence a outro espaço ou não está disponível.");
    assertProposalOptionClosure(proposal, { venueId, startDate, endDate });
    if (proposal.rentalCategoryId && (+proposal.startDate !== +startDate || +proposal.endDate !== +endDate)) {
      throw new HttpBadRequestError("O período da reserva precisa corresponder ao orçamento.");
    }
    if (proposal.rentalCategoryId && closingDateTypes.includes(type) && proposal.type !== type) {
      throw new HttpBadRequestError("Use o tipo de agendamento da categoria do orçamento.");
    }
  }

  private findOverlap(db: Prisma.TransactionClient, { endDate, startDate, venueId, dataeEventId }: ValidateDateParam) {
    return db.dateEvent.findFirst({
      where: {
        venueId,
        endDate: { gt: startDate },
        startDate: { lt: endDate },
        ...(dataeEventId ? { id: { not: dataeEventId } } : {}),
      },
    });
  }

  async delete(reference: string): Promise<DateEvent | null> {
    const { venueId } = await this.prisma.dateEvent.findUniqueOrThrow({ where: { id: reference }, select: { venueId: true } });
    return this.prisma.$transaction(async (db) => {
      await db.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
      const event = await db.dateEvent.delete({ where: { id: reference } });
      if (event.proposalId) await this.syncClosure(db, venueId, event.proposalId);
      await recordDateEvent(db, event, null);
      return event;
    });
  }

  async getById(param: string): Promise<DateEvent | null> {
    return await this.prisma.dateEvent.findFirst({
      where: {
        id: param
      }
    })
  }

  async update({ data, dateEventId }: UpdateDateEventDbSchema): Promise<DateEvent | null> {
    if (!data.startDate && !data.endDate && !data.type) {
      return this.prisma.dateEvent.update({ where: { id: dateEventId }, data });
    }
    const { venueId } = await this.prisma.dateEvent.findUniqueOrThrow({ where: { id: dateEventId }, select: { venueId: true } });
    return this.prisma.$transaction(async (db) => {
      await db.$queryRaw`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
      const current = await db.dateEvent.findUniqueOrThrow({ where: { id: dateEventId } });
      const startDate = data.startDate ?? current.startDate;
      const endDate = data.endDate ?? current.endDate;
      await this.assertAvailable(db, { venueId, startDate, endDate, dataeEventId: dateEventId });
      if (current.proposalId && (data.type ?? current.type) !== "VISIT") {
        await this.checkProposal(db, current.proposalId, venueId, { startDate, endDate, type: data.type ?? current.type });
      }
      const rescheduled = +current.startDate !== +startDate || +current.endDate !== +endDate
        || current.type !== (data.type ?? current.type);
      const event = await db.dateEvent.update({ where: { id: dateEventId }, data });
      if (current.proposalId) await this.syncClosure(db, venueId, current.proposalId, rescheduled);
      await recordDateEvent(db, current, event);
      return event;
    });
  }

  async list({ venueId, proposalId }: ListDateEventRequestQuerySchema, details?: DateEventListDetails) {
    const canViewProposal = details?.canViewProposal ?? false;
    const canViewPersonalInfo = details?.canViewPersonalInfo ?? false;
    const canViewPhone = canViewPersonalInfo || (details?.canMessage ?? false);
    const canEditProposalDates = details?.canEditProposalDates ?? false;
    const events = await this.prisma.dateEvent.findMany({
      where: {
        ...(venueId && {
          venueId,
        }),
        ...(proposalId && {
          proposalId,
        }),
      },
      include: {
        proposal: {
          select: {
            guestNumber: true,
            venueId: !!details,
            publicCode: canViewProposal,
            completeClientName: canViewPersonalInfo,
            completeCompanyName: canViewPersonalInfo,
            eventCategory: canViewProposal,
            approved: canViewProposal,
            description: canViewProposal,
            email: canViewPersonalInfo,
            whatsapp: canViewPhone,
            rentalCategoryId: canEditProposalDates,
            optionSet: canEditProposalDates ? { select: { publishedRevision: true } } : false,
          },
        },
      },
      orderBy: { startDate: "asc" },
    });

    if (!details) return events;

    const personalScales = venueId
      ? await readPersonalAgendaScales(this.prisma, venueId, details.viewerUserId,
        events.filter((event) => event.venueId === venueId && event.proposal?.venueId === venueId))
      : undefined;

    return events.map((event) => {
      const myConfirmedServices = personalScales?.get(event.id) ?? [];
      if (!event.proposal || event.proposal.venueId !== event.venueId) return { ...event, proposal: null, myConfirmedServices };

      const { venueId, email, whatsapp, rentalCategoryId, optionSet, ...proposal } = event.proposal;
      const visit = event.type === "VISIT";
      return {
        ...event,
        myConfirmedServices,
        proposal: {
          ...proposal,
          ...(visit && canViewPersonalInfo && { email }),
          ...(visit && canViewPhone && { whatsapp }),
          ...(canEditProposalDates && {
            canReschedule: visit || (event.type !== "PROPOSAL" && !rentalCategoryId && !optionSet?.publishedRevision),
          }),
        },
      };
    });
  }

  async occupancyRows({ venueId, types, range }: OccupancyRowsQuery): Promise<OccupancyReportRow[]> {
    return await this.prisma.dateEvent.findMany({
      where: {
        venueId,
        type: { in: types },
        startDate: { lt: range.lt },
        endDate: { gt: range.gte },
      },
      select: { type: true, startDate: true, endDate: true },
    })
  }

  async visitStudyVisits({ venueId, range }: VisitStudyVisitsQuery): Promise<VisitStudyVisitRow[]> {
    return await this.prisma.dateEvent.findMany({
      where: {
        venueId,
        type: "VISIT",
        startDate: { gte: range.gte, lt: range.lt },
      },
      select: { proposalId: true, startDate: true },
    })
  }
}
