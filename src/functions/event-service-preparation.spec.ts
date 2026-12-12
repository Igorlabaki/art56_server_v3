import { describe, expect, it } from "vitest";
import { planEventServicePreparation, type PreparationDateInput, type PreparationLine } from "./event-service-preparation";

const start = new Date("2026-12-18T22:00:00");
const end = new Date("2026-12-19T04:00:00");

function date(id: string, type: PreparationDateInput["type"], from = start, to = end): PreparationDateInput {
    return { id, type, startDate: from, endDate: to };
}

function plan(approved: boolean, dates: PreparationDateInput[], lines: PreparationLine[], extra?: { paid?: boolean; commercialStart?: Date }) {
    return planEventServicePreparation({ approved, dates, lines, ...extra });
}

describe("preparação de serviços", () => {
    it("approved falso fica desligado com data comercial, pagamento e visita", () => {
        const result = plan(false, [date("visita", "VISIT")], [{ serviceId: "srv-a", serviceName: "Alpha" }], {
            paid: true,
            commercialStart: start,
        });
        expect(result).toEqual({ enabled: false, reason: "not-event", dates: [], services: [] });
    });

    it("um tipo de fechamento liga e visita, outro e proposta ficam de fora", () => {
        for (const type of ["EVENT", "PRODUCTION", "BARTER", "OVERNIGHT"] as const) {
            const result = plan(true, [date("fecha", type), date("visita", "VISIT"), date("outro", "OTHER"), date("proposta", "PROPOSAL")], [
                { serviceId: "srv-a", serviceName: "Alpha" },
            ]);
            expect(result.enabled).toBe(true);
            expect(result.reason).toBeUndefined();
            expect(result.dates.map((item) => item.id)).toEqual(["fecha"]);
        }
    });

    it("sumir a última data de fechamento desliga", () => {
        const lines = [{ serviceId: "srv-a", serviceName: "Alpha" }];
        expect(plan(true, [date("fecha", "EVENT")], lines).enabled).toBe(true);
        const gone = plan(false, [date("visita", "VISIT")], lines);
        expect(gone.enabled).toBe(false);
        expect(gone.reason).toBe("not-event");
        expect(gone.dates).toEqual([]);
        expect(gone.services).toEqual([]);
    });

    it("intervalo que cruza a meia-noite continua um id", () => {
        const result = plan(true, [date("noite", "OVERNIGHT")], [{ serviceId: "srv-a", serviceName: "Alpha" }]);
        expect(result.dates).toEqual([date("noite", "OVERNIGHT")]);
    });

    it("duas linhas com o mesmo serviceId são um serviço e o nome não é a chave", () => {
        const result = plan(true, [date("fecha", "EVENT")], [
            { serviceId: "srv-a", serviceName: "  ", catalogName: "Catalogo A" },
            { serviceId: "srv-a", serviceName: "Nome da linha" },
            { serviceId: "srv-b", serviceName: "", catalogName: "Catalogo B" },
        ]);
        expect(result.services).toEqual([
            { serviceId: "srv-a", name: "Nome da linha" },
            { serviceId: "srv-b", name: "Catalogo B" },
        ]);
    });

    it("serviceId ausente no resultado é retirada e o recriado continua o mesmo serviço", () => {
        const dates = [date("fecha", "EVENT")];
        const before = plan(true, dates, [
            { serviceId: "srv-a", serviceName: "Alpha" },
            { serviceId: "srv-b", serviceName: "Beta" },
        ]);
        const after = plan(true, dates, [{ serviceId: "srv-a", serviceName: "Alpha refeita" }]);
        const removed = before.services.map((service) => service.serviceId).filter((id) => !after.services.some((service) => service.serviceId === id));
        expect(removed).toEqual(["srv-b"]);
        expect(after.services).toEqual([{ serviceId: "srv-a", name: "Alpha refeita" }]);
    });

    it("evento sem data aplicável lista o serviço e não a visita", () => {
        const result = plan(true, [date("visita", "VISIT")], [{ serviceId: "srv-a", catalogName: "Alpha" }]);
        expect(result.enabled).toBe(false);
        expect(result.reason).toBe("no-operational-date");
        expect(result.dates).toEqual([]);
        expect(result.services).toEqual([{ serviceId: "srv-a", name: "Alpha" }]);
    });
});
