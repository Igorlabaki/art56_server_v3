import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { readEventPendencies } from "./read";
import { defaultEventPendencySettings, evaluateEventPendencies, eventPendencyClock, eventPendencyMonthRange, withinEventPendencyWindow } from "./rules";

const start = new Date("2026-04-25T17:00:00Z");
const end = new Date("2026-04-26T02:00:00Z");
const today = new Date("2026-04-20T16:00:00Z");
const rights = new Set(["VIEW_PROPOSAL_INFO", "VIEW_PROPOSAL_ATTENDANCE_LIST", "VIEW_PROPOSAL_SCHEDULE"]);

describe("janela civil das pendências", () => {
    it("aplica os limites de 0, 7, 14 dias e inclui o pernoite até o fim do dia civil", () => {
        const clock = (iso: string) => eventPendencyClock(new Date(iso)).dayNumber;
        expect(withinEventPendencyWindow(start, end, clock("2026-04-18T02:59:59Z"), 7)).toBe(false);
        expect(withinEventPendencyWindow(start, end, clock("2026-04-18T03:00:00Z"), 7)).toBe(true);
        expect(withinEventPendencyWindow(start, end, clock("2026-04-11T03:00:00Z"), 14)).toBe(true);
        expect(withinEventPendencyWindow(start, end, clock("2026-04-25T02:59:59Z"), 0)).toBe(false);
        expect(withinEventPendencyWindow(start, end, clock("2026-04-25T03:00:00Z"), 0)).toBe(true);
        expect(withinEventPendencyWindow(start, end, clock("2026-04-27T02:59:59Z"), 0)).toBe(true);
        expect(withinEventPendencyWindow(start, end, clock("2026-04-27T03:00:00Z"), 0)).toBe(false);
        expect(eventPendencyClock(new Date("2026-12-31T23:00:00Z")).recheckAt).toBe("2027-01-01T03:00:00.000Z");
        expect(eventPendencyMonthRange("2026-04")).toEqual({ from: new Date("2026-03-29"), until: new Date("2026-05-03") });
    });
});

describe("cálculo e leitura das pendências", () => {
    it("distingue pagamento ausente, saldo, quitação e proposta sem valor a receber", () => {
        const settings = { ...defaultEventPendencySettings, warnContract: true, warnPayment: true };
        const facts = { expected: null, guests: 1, workers: 1, hasSchedule: true, services: [], hasSignedContract: false };
        const payment = (totalCents: number, paidCents: number) => ({ ...facts, payment: { totalCents, paidCents } });

        expect(evaluateEventPendencies(settings, payment(100_000, 0))).toEqual([
            { kind: "SIGNED_CONTRACT_MISSING" }, { kind: "PAYMENT_MISSING" },
        ]);
        expect(evaluateEventPendencies({ ...settings, warnContract: false }, payment(100_000, 25_000))).toEqual([
            { kind: "PAYMENT_BALANCE_DUE", remainingCents: 75_000 },
        ]);
        for (const values of [payment(0, 0), payment(100_000, 100_000), payment(100_000, 110_000)]) {
            expect(evaluateEventPendencies(settings, { ...values, hasSignedContract: true })).toEqual([]);
        }
    });

    it("lê contratos e lançamentos em lote para datas autorizadas e reflete alterações", async () => {
        const proposal = { id: "proposal", guestNumber: 30, totalAmount: 1000 };
        const dates = [{ id: "first", startDate: start, endDate: end, proposal }, { id: "second", startDate: end, endDate: end, proposal }];
        const db = {
            venueEventPendenciesSettings: { findUnique: vi.fn().mockResolvedValue({
                venueId: "venue", leadDays: 7n, warnGuests: false, warnWorkers: false, warnSchedule: false, warnContract: true, warnPayment: true,
            }) },
            dateEvent: { findMany: vi.fn().mockResolvedValue(dates) },
            document: { groupBy: vi.fn().mockResolvedValue([]) },
            payment: { findMany: vi.fn().mockResolvedValue([{ proposalId: "proposal", amount: 100.11 }, { proposalId: "proposal", amount: 149.89 }]) },
        };
        const prisma = db as unknown as PrismaClient;
        const access = new Set(["EDIT_PROPOSAL_DOCUMENTS", "VIEW_PROPOSAL_PAYMENTS"]);
        const agenda = await readEventPendencies(prisma, "venue", access, { month: "2026-04" }, today);
        expect(agenda.dates).toHaveLength(2);
        expect(agenda.dates[0].items).toEqual([{ kind: "SIGNED_CONTRACT_MISSING" }, { kind: "PAYMENT_BALANCE_DUE", remainingCents: 75_000 }]);
        expect(agenda.dates[1].items).toEqual(agenda.dates[0].items);
        expect(db.document.groupBy).toHaveBeenCalledTimes(1);
        expect(db.document.groupBy).toHaveBeenCalledWith({
            by: ["proposalId"], where: { proposalId: { in: ["proposal"] }, paymentId: null, isSignedContract: true },
        });
        expect(db.payment.findMany).toHaveBeenCalledTimes(1);
        expect(db.payment.findMany).toHaveBeenCalledWith({
            where: { venueId: "venue", proposalId: { in: ["proposal"] } }, select: { proposalId: true, amount: true },
        });

        db.dateEvent.findMany.mockResolvedValue([dates[1]]);
        const details = await readEventPendencies(prisma, "venue", access, { proposalId: "proposal", dateEventId: "second" }, today);
        expect(details.dates).toEqual([agenda.dates[1]]);

        db.document.groupBy.mockResolvedValue([{ proposalId: "proposal" }]);
        db.payment.findMany.mockResolvedValue([{ proposalId: "proposal", amount: 1000 }]);
        const resolved = await readEventPendencies(prisma, "venue", access, { month: "2026-04" }, today);
        expect(resolved.dates).toEqual([]);

        db.document.groupBy.mockClear();
        db.payment.findMany.mockClear();
        const limited = await readEventPendencies(prisma, "venue", new Set(), { month: "2026-04" }, today);
        expect(limited.dates).toEqual([]);
        expect(db.document.groupBy).not.toHaveBeenCalled();
        expect(db.payment.findMany).not.toHaveBeenCalled();
    });

    it("gera uma única pendência de convidados, mede o que falta e retira aos 40", () => {
        const facts = { expected: 40, guests: 30, workers: 1, hasSchedule: true, services: [] };
        expect(evaluateEventPendencies(defaultEventPendencySettings, facts)).toEqual([
            { kind: "GUEST_LIST_INCOMPLETE", registered: 30, expected: 40, missing: 10 },
        ]);
        expect(evaluateEventPendencies(defaultEventPendencySettings, { ...facts, guests: 0 })).toEqual([{ kind: "GUEST_LIST_EMPTY" }]);
        expect(evaluateEventPendencies(defaultEventPendencySettings, { ...facts, expected: null })).toEqual([]);
        expect(evaluateEventPendencies(defaultEventPendencySettings, { ...facts, guests: 40 })).toEqual([]);
        expect(evaluateEventPendencies({ ...defaultEventPendencySettings, warnGuests: false }, facts)).toEqual([]);
    });

    it("lê duas datas em lote e retira o aviso só na data com equipe salva", async () => {
        const proposal = { id: "proposal", guestNumber: 40 };
        const line = { proposalId: proposal.id, serviceId: "photo", serviceName: null, service: { name: "Fotografia" } };
        const dates = [{ id: "sexta", startDate: start, endDate: end, proposal }, { id: "sabado", startDate: end, endDate: end, proposal }];
        const db = {
            venueEventPendenciesSettings: { findUnique: vi.fn().mockResolvedValue(null) },
            dateEvent: { findMany: vi.fn().mockResolvedValue(dates) },
            person: { groupBy: vi.fn().mockResolvedValue([{ proposalId: proposal.id, type: "GUEST", _count: { _all: 30 } }]) },
            schedule: { groupBy: vi.fn().mockResolvedValue([]) },
            proposalService: { findMany: vi.fn().mockResolvedValue([line, { ...line, serviceName: "Foto" }, { ...line, serviceId: "buffet", service: { name: "Buffet" } }]) },
            eventServiceScale: { findMany: vi.fn().mockResolvedValue([{ proposalId: proposal.id, serviceId: "photo", dateEventId: "sexta" }]) },
        };
        const prisma = db as unknown as PrismaClient;
        const results = await readEventPendencies(prisma, "venue", rights, { month: "2026-04" }, today);
        expect(results.dates.map(date => date.items.filter(item => item.kind === "SERVICE_TEAM_MISSING").map(item => item.name))).toEqual([["Buffet"], ["Buffet", "Foto"]]);
        expect(db.person.groupBy).toHaveBeenCalledTimes(1);
        expect(db.eventServiceScale.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "venue", endedAt: null, activeKey: { not: null }, contacts: { some: {} } }),
        }));

        db.dateEvent.findMany.mockResolvedValue([dates[1]]);
        const details = await readEventPendencies(prisma, "venue", rights, { proposalId: proposal.id, dateEventId: "sabado" }, today);
        expect(details.dates).toEqual([results.dates[1]]);
        const limited = await readEventPendencies(prisma, "venue", new Set(["VIEW_PROPOSAL_SCHEDULE"]), { month: "2026-04" }, today);
        expect(limited.dates[0].items).toEqual([{ kind: "SCHEDULE_MISSING" }]);
    });
});
