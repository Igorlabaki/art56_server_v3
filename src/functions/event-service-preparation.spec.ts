import { describe, expect, it } from "vitest";
import { closingDateTypes } from "../use-cases/partners/reconcile";
import {
    approvedFromClosingDates,
    describePreparation,
    type PreparationDate,
    type PreparationLine,
} from "./event-service-preparation";

const fridayNight = new Date("2026-12-11T22:00:00.000Z");
const saturdayMorning = new Date("2026-12-12T06:00:00.000Z");

function date(id: string, type: string): PreparationDate {
    return { id, type, startDate: fridayNight, endDate: saturdayMorning };
}

function line(serviceId: string, serviceName: string | null, catalogName: string, lineId = `line-${serviceId}`): PreparationLine {
    return { lineId, serviceId, serviceName, catalogName };
}

describe("preparação de serviços", () => {
    it("approved falso permanece desligado com data comercial, pagamento ou visita", () => {
        const view = describePreparation({
            approved: false,
            dates: [date("visita", "VISIT")],
            lines: [line("srv-1", "Serviço A", "Catálogo A")],
        });

        expect(view.enabled).toBe(false);
        expect(view.dates).toEqual([]);
        expect(view.services).toEqual([]);
    });

    it("um tipo de fechamento liga e visita, outro e proposta não entram", () => {
        for (const type of closingDateTypes) {
            const view = describePreparation({
                approved: true,
                dates: [date("fecha", type), date("visita", "VISIT"), date("outro", "OTHER"), date("proposta", "PROPOSAL")],
                lines: [line("srv-1", null, "Catálogo A")],
            });
            expect(view.enabled).toBe(true);
            expect(view.dates.map((item) => item.id)).toEqual(["fecha"]);
        }
    });

    it("sumir a última data de fechamento desliga", () => {
        const onlyVisit = [date("visita", "VISIT")];
        expect(approvedFromClosingDates(onlyVisit)).toBe(false);
        expect(describePreparation({
            approved: approvedFromClosingDates(onlyVisit),
            dates: onlyVisit,
            lines: [line("srv-1", "Serviço A", "Catálogo A")],
        }).enabled).toBe(false);
    });

    it("um intervalo que cruza a meia-noite continua um id", () => {
        const overnight = date("sexta-sabado", "EVENT");
        const view = describePreparation({
            approved: true,
            dates: [overnight],
            lines: [line("srv-1", "Serviço A", "Catálogo A")],
        });
        expect(view.dates).toHaveLength(1);
        expect(view.dates[0].id).toBe("sexta-sabado");
        expect(view.dates[0].startDate).toBe(fridayNight);
        expect(view.dates[0].endDate).toBe(saturdayMorning);
    });

    it("duas linhas com o mesmo serviceId são um serviço e o nome não é a chave", () => {
        const view = describePreparation({
            approved: true,
            dates: [date("evento", "EVENT")],
            lines: [
                line("srv-1", "Nome da linha", "Nome do catálogo", "line-a"),
                line("srv-1", "Outro nome", "Nome do catálogo", "line-b"),
                line("srv-2", "  ", "Catálogo B", "line-c"),
            ],
        });
        expect(view.services).toEqual([
            { serviceId: "srv-1", name: "Nome da linha" },
            { serviceId: "srv-2", name: "Catálogo B" },
        ]);
        expect(view.services.some((service) => service.name === "Outro nome")).toBe(false);
    });

    it("serviceId ausente é retirada e o mesmo serviceId depois da recriação continua", () => {
        const recreated = describePreparation({
            approved: true,
            dates: [date("evento", "EVENT")],
            lines: [line("srv-1", "Serviço A", "Catálogo A", "line-nova")],
            previousServiceIds: ["srv-1", "srv-2"],
        });
        expect(recreated.keptServiceIds).toEqual(["srv-1"]);
        expect(recreated.withdrawnServiceIds).toEqual(["srv-2"]);

        const returned = describePreparation({
            approved: true,
            dates: [date("evento", "EVENT")],
            lines: [line("srv-2", "Serviço B", "Catálogo B", "line-de-novo")],
            previousServiceIds: [],
        });
        expect(returned.addedServiceIds).toEqual(["srv-2"]);
        expect(returned.keptServiceIds).toEqual([]);
    });
});
