import { describe, expect, it } from "vitest";
import { describePreparation } from "../../../functions/event-service-preparation";
import { PreparationConflictError, PreparationDisabledError } from "./errors";
import { confirmTeam, presentPreparation, reconcileScales, saveTeam, type PreparationState } from "./state";

const updatedAt = "2026-12-11T12:00:00.000Z";

function state(approved: boolean): PreparationState {
    return {
        proposal: { id: "prop-1", venueId: "venue-1", approved, updatedAt },
        dates: [
            { id: "visita", type: "VISIT", startDate: new Date("2026-12-10T15:00:00.000Z"), endDate: new Date("2026-12-10T16:00:00.000Z") },
            { id: "sexta", type: "EVENT", startDate: new Date("2026-12-11T22:00:00.000Z"), endDate: new Date("2026-12-12T02:00:00.000Z") },
            { id: "sabado", type: "EVENT", startDate: new Date("2026-12-12T18:00:00.000Z"), endDate: new Date("2026-12-12T23:00:00.000Z") },
        ],
        lines: [
            { lineId: "line-1", serviceId: "srv-a", serviceName: "Limpeza", catalogName: "Catálogo A" },
            { lineId: "line-2", serviceId: "srv-b", serviceName: "  ", catalogName: "Buffet" },
        ],
        contacts: [
            { id: "ana", venueId: "venue-1", type: "TEAM_MEMBER", name: "Ana" },
            { id: "bia", venueId: "venue-1", type: "TEAM_MEMBER", name: "Bia" },
        ],
        scales: [],
        indications: [{ proposalId: "prop-1", contactId: "ana" }],
        tasks: [{ id: "task-1", status: "OPEN" }],
    };
}

describe("jornada integrada da preparação", () => {
    it("orçamento fica desligado e a visita não abre escala", () => {
        const described = describePreparation({
            approved: false,
            dates: state(false).dates,
            lines: state(false).lines,
        });
        expect(described.enabled).toBe(false);
        expect(described.services).toEqual([]);
        const presented = presentPreparation(state(false));
        expect(presented.view).toEqual({ enabled: false, reason: "not-event", services: [] });
        expect(presented.state.scales).toEqual([]);
        expect(() => saveTeam(state(false), { serviceId: "srv-a", dateEventId: "visita", contactIds: ["ana"] })).toThrow(PreparationDisabledError);
    });

    it("ao virar evento só os serviços incluídos ficam pendentes nas datas de fechamento", () => {
        const presented = presentPreparation(state(true));
        expect(presented.view.services.map((service) => service.name)).toEqual(["Limpeza", "Buffet"]);
        expect(presented.view.services.every((service) => service.pending && service.confirmedDates === 0)).toBe(true);
        expect(presented.state.scales.map((scale) => scale.dateEventId).sort()).toEqual(["sabado", "sabado", "sexta", "sexta"]);
        expect(presented.state.scales.some((scale) => scale.dateEventId === "visita")).toBe(false);
        expect(presented.state.indications).toEqual(state(true).indications);
        expect(presented.state.tasks).toEqual(state(true).tasks);
    });

    it("salvar, confirmar, aceitar revisão e trocar uma data preserva o outro OK", () => {
        let current = presentPreparation(state(true)).state;
        current = saveTeam(current, { serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] });
        current = saveTeam(current, { serviceId: "srv-a", dateEventId: "sabado", contactIds: ["ana"] });
        const versions = Object.fromEntries(current.scales.filter((scale) => scale.serviceId === "srv-a").map((scale) => [scale.dateEventId, scale.version]));
        current = confirmTeam(current, {
            serviceId: "srv-a",
            dateEventIds: ["sexta", "sabado"],
            contactIds: ["ana"],
            versions,
            userId: "user-1",
            confirmedAt: "2026-12-11T15:00:00.000Z",
        });
        current = reconcileScales({
            ...current,
            lines: current.lines.map((line) => ({ ...line, lineId: `${line.lineId}-nova` })),
            proposal: { ...current.proposal!, updatedAt: "2026-12-11T16:00:00.000Z" },
        });
        expect(current.scales.find((scale) => scale.serviceId === "srv-a" && scale.dateEventId === "sexta")?.confirmedAt).toBe("2026-12-11T15:00:00.000Z");
        current = saveTeam(current, { serviceId: "srv-a", dateEventId: "sabado", contactIds: ["bia"] });
        const view = presentPreparation(current).view.services.find((service) => service.serviceId === "srv-a");
        expect(view?.confirmedDates).toBe(1);
        expect(view?.applicableDates).toBe(2);
        expect(view?.dates.find((date) => date.dateEventId === "sexta")?.confirmed).toBe(true);
        expect(view?.dates.find((date) => date.dateEventId === "sabado")?.confirmed).toBe(false);
        expect(current.indications).toEqual([{ proposalId: "prop-1", contactId: "ana" }]);
        expect(current.tasks).toEqual([{ id: "task-1", status: "OPEN" }]);
        expect(current.proposal?.updatedAt).toBe("2026-12-11T16:00:00.000Z");
    });

    it("duas leituras não confirmam a composição antiga", () => {
        let current = saveTeam(presentPreparation(state(true)).state, { serviceId: "srv-b", dateEventId: "sexta", contactIds: ["ana"] });
        const staleVersion = current.scales.find((scale) => scale.serviceId === "srv-b")!.version;
        current = saveTeam(current, { serviceId: "srv-b", dateEventId: "sexta", contactIds: ["bia"] });
        expect(() => confirmTeam(current, {
            serviceId: "srv-b",
            dateEventIds: ["sexta"],
            contactIds: ["ana"],
            versions: { sexta: staleVersion },
            userId: "user-2",
        })).toThrow(PreparationConflictError);
        expect(current.scales.find((scale) => scale.serviceId === "srv-b" && !scale.endedAt)?.confirmedAt).toBeNull();
    });
});
