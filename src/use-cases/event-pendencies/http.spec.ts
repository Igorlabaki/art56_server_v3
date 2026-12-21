import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEventPendencySettings, getProposalEventPendencies, getVenueEventPendencies, putEventPendencySettings } from "./http";

const db = vi.hoisted(() => ({
    venue: { findUnique: vi.fn() },
    userVenuePermission: { findFirst: vi.fn() },
    proposal: { findUnique: vi.fn() },
    dateEvent: { findMany: vi.fn(), findFirst: vi.fn() },
    venueEventPendenciesSettings: { findUnique: vi.fn(), upsert: vi.fn() },
}));
vi.mock("../../services/prisma-client", () => ({ default: db }));

const request = (input: { params?: Record<string, string>; query?: Record<string, string>; body?: object } = {}) => ({
    user: { id: "user" }, params: {}, query: {}, ...input,
}) as unknown as Request;

function reply() {
    const result = { json: vi.fn(), set: vi.fn(), status: vi.fn() };
    result.status.mockReturnValue(result);
    return { result, response: result as unknown as Response };
}

beforeEach(() => {
    vi.resetAllMocks();
    db.venue.findUnique.mockResolvedValue({ id: "venue", organizationId: "org" });
    db.proposal.findUnique.mockResolvedValue({ venueId: "venue" });
    db.venueEventPendenciesSettings.findUnique.mockResolvedValue(null);
    db.dateEvent.findMany.mockResolvedValue([]);
});

describe("contrato HTTP de pendências", () => {
    it("devolve os padrões do espaço e preserva zero e falsos no salvamento", async () => {
        const { result, response } = reply();
        const params = { venueId: "venue" };
        await getEventPendencySettings(request({ params }), response, vi.fn());
        expect(result.json).toHaveBeenLastCalledWith({ data: {
            leadDays: 7, warnGuests: true, warnWorkers: true, warnSchedule: true, warnContract: false, warnPayment: false,
        } });
        const body = { leadDays: 0, warnGuests: true, warnWorkers: false, warnSchedule: false };
        const data = { ...body, leadDays: BigInt(0) };
        db.venueEventPendenciesSettings.upsert.mockResolvedValue({ venueId: "venue", ...data, warnContract: true, warnPayment: false });
        await putEventPendencySettings(request({ params, body }), response, vi.fn());
        expect(db.venueEventPendenciesSettings.upsert).toHaveBeenCalledWith({ where: params, create: { ...params, ...data }, update: data });
        expect(result.json).toHaveBeenLastCalledWith({ data: { ...body, warnContract: true, warnPayment: false } });
        await putEventPendencySettings(request({ params, body: { ...body, warnContract: false, warnPayment: true } }), response, vi.fn());
        expect(db.venueEventPendenciesSettings.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
            update: { ...data, warnContract: false, warnPayment: true },
        }));
        await putEventPendencySettings(request({ params, body: { ...body, leadDays: -1 } }), response, vi.fn());
        expect(result.status).toHaveBeenLastCalledWith(400);
        await putEventPendencySettings(request({ params, body: { ...body, warnPayment: "false" } }), response, vi.fn());
        expect(result.status).toHaveBeenLastCalledWith(400);
        expect(db.venueEventPendenciesSettings.upsert).toHaveBeenCalledTimes(2);
    });

    it("rejeita quem não tem acesso à Agenda e não aceita data de outra proposta ou espaço", async () => {
        const { result, response } = reply();
        db.userVenuePermission.findFirst.mockResolvedValueOnce({ permissions: "VIEW_PROPOSAL_INFO" });
        await getVenueEventPendencies(request({ params: { venueId: "venue" }, query: { month: "2026-04" } }), response, vi.fn());
        expect(result.status).toHaveBeenLastCalledWith(403);
        expect(db.dateEvent.findMany).not.toHaveBeenCalled();

        db.userVenuePermission.findFirst.mockResolvedValueOnce({ permissions: "VIEW_PROPOSAL_INFO" });
        db.dateEvent.findFirst.mockResolvedValueOnce(null);
        await getProposalEventPendencies(request({ params: { proposalId: "proposal" }, query: { dateEventId: "wrong-date" } }), response, vi.fn());
        expect(db.dateEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "wrong-date", venueId: "venue", proposalId: "proposal" } }));
        expect(result.status).toHaveBeenLastCalledWith(404);
        expect(db.dateEvent.findMany).not.toHaveBeenCalled();
    });
});
