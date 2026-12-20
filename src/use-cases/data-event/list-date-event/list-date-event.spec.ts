import type { PrismaClient, UserVenuePermission } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { PrismaDateEventRepository } from "../../../repositories/in-prisma/date-event-in-prisma-repository";
import { ListDateEventsUseCase } from "./use-case-list-date-event";

const query = { venueId: "venue-a", includeDetails: "true" } as const;

function setup(permissions?: string) {
  const list = vi.fn().mockResolvedValue([]);
  const findVenue = vi.fn().mockResolvedValue({ organizationId: "organization-a" });
  const getUserVenuePermission = vi.fn().mockResolvedValue(permissions ? { permissions } as UserVenuePermission : null);
  const useCase = new ListDateEventsUseCase({ list }, findVenue, { getUserVenuePermission });
  return { list, getUserVenuePermission, useCase };
}

describe("dados do orçamento na lista da Agenda", () => {
  it("mantém a listagem antiga sem pedir dados adicionais", async () => {
    const { list, getUserVenuePermission, useCase } = setup();
    await useCase.execute({ proposalId: "proposal-a" }, "user-a");
    expect(list).toHaveBeenCalledWith({ proposalId: "proposal-a" }, undefined);
    expect(getUserVenuePermission).not.toHaveBeenCalled();
  });

  it.each([
    { userId: undefined, venueId: "venue-a", permissions: "VIEW_VENUE_CALENDAR", statusCode: 401 },
    { userId: "user-a", venueId: undefined, permissions: "VIEW_VENUE_CALENDAR", statusCode: 400 },
    { userId: "user-a", venueId: "venue-a", permissions: undefined, statusCode: 403 },
    { userId: "user-a", venueId: "venue-a", permissions: "VIEW_VENUE_CALENDAR_OTHER", statusCode: 403 },
  ])("recusa a projeção sem autorização do espaço ($statusCode)", async ({ userId, venueId, permissions, statusCode }) => {
    const { list, useCase } = setup(permissions);
    await expect(useCase.execute({ ...query, venueId }, userId)).rejects.toMatchObject({ statusCode });
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    { permissions: "VIEW_VENUE_CALENDAR", canViewProposal: false, canViewPersonalInfo: false, canMessage: false, canEditProposalDates: false },
    { permissions: "VIEW_VENUE_CALENDAR, VIEW_PROPOSAL_INFO, EDIT_PROPOSAL_DATES", canViewProposal: true, canViewPersonalInfo: false, canMessage: false, canEditProposalDates: false },
    { permissions: "VIEW_VENUE_CALENDAR,SEND_PROPOSAL_TEXT", canViewProposal: false, canViewPersonalInfo: false, canMessage: true, canEditProposalDates: false },
    { permissions: "VIEW_VENUE_CALENDAR,VIEW_PROPOSAL_INFO,VIEW_PROPOSAL_PERSONAL_INFO,SEND_PROPOSAL_TEXT,VIEW_PROPOSAL_DATES,EDIT_PROPOSAL_DATES", canViewProposal: true, canViewPersonalInfo: true, canMessage: true, canEditProposalDates: true },
  ])("carrega os campos permitidos para o vínculo com o espaço", async ({ permissions, ...details }) => {
    const { list, getUserVenuePermission, useCase } = setup(permissions);
    await useCase.execute(query, "user-a");
    expect(getUserVenuePermission).toHaveBeenCalledWith({ venueId: "venue-a", userId: "user-a", organizationId: "organization-a" });
    expect(list).toHaveBeenCalledWith(query, { ...details, viewerUserId: "user-a" });
  });

  it("omite detalhes de outro espaço e mantém o contato restrito às visitas", async () => {
    const proposal = { venueId: "venue-a", guestNumber: 12, whatsapp: "+5511988887777", rentalCategoryId: "rental-1" };
    const findMany = vi.fn().mockResolvedValue([
      { id: "visit", venueId: "venue-a", type: "VISIT", proposal },
      { id: "event", venueId: "venue-a", type: "EVENT", proposal },
      { id: "unlinked", venueId: "venue-a", type: "OTHER", proposal: null },
      { id: "other-venue", venueId: "venue-a", type: "VISIT", proposal: { ...proposal, venueId: "venue-b" } },
    ]);
    const repository = new PrismaDateEventRepository({ dateEvent: { findMany } } as unknown as PrismaClient);
    const events = await repository.list(query, {
      viewerUserId: "user-a", canViewProposal: false, canViewPersonalInfo: false, canMessage: true, canEditProposalDates: true,
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { venueId: "venue-a" },
      include: { proposal: { select: expect.objectContaining({ whatsapp: true, email: false, description: false, completeClientName: false }) } },
    }));
    expect(events.map((event) => event.proposal)).toEqual([
      { guestNumber: 12, whatsapp: proposal.whatsapp, canReschedule: true },
      { guestNumber: 12, canReschedule: false },
      null,
      null,
    ]);
    expect(events.every((event) => "myConfirmedServices" in event && event.myConfirmedServices?.length === 0)).toBe(true);
  });
});
