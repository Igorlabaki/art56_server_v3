import { describe, expect, it } from "vitest";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import type { PreparationState } from "./state";
import { confirmationCount, confirmTeam, saveTeam } from "./state";
import { PreparationConflictError } from "./errors";

const updatedAt = "2026-12-11T12:00:00.000Z";

function base(): PreparationState {
    return {
        proposal: { id: "prop-1", venueId: "venue-1", approved: true, updatedAt },
        dates: [
            { id: "sexta", type: "EVENT", startDate: new Date("2026-12-11T22:00:00.000Z"), endDate: new Date("2026-12-12T02:00:00.000Z") },
            { id: "sabado", type: "EVENT", startDate: new Date("2026-12-12T18:00:00.000Z"), endDate: new Date("2026-12-12T23:00:00.000Z") },
        ],
        lines: [
            { lineId: "line-1", serviceId: "srv-1", serviceName: "Serviço A", catalogName: "Catálogo A" },
        ],
        contacts: [
            { id: "ana", venueId: "venue-1", type: "TEAM_MEMBER", name: "Ana" },
            { id: "joao", venueId: "venue-1", type: "SUPPLIER", name: "João" },
            { id: "bia", venueId: "venue-1", type: "TEAM_MEMBER", name: "Bia" },
        ],
        scales: [],
        indications: [{ proposalId: "prop-1", contactId: "joao" }],
        tasks: [{ id: "task-1", status: "OPEN" }],
    };
}

describe("salvar e confirmar a equipe", () => {
    it("salvar avança a versão e guarda a versão que estava na leitura", () => {
        const saved = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana"] });
        expect(saved.scales[0].baseVersion).toBe(0);
        expect(saved.scales[0].version).toBe(1);
        const replaced = saveTeam(saved, { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["bia"] });
        expect(replaced.scales[0].baseVersion).toBe(1);
        expect(replaced.scales[0].version).toBe(2);
    });

    it("salvar duas pessoas devolve as duas e a data segue pendente", () => {
        const saved = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana", "joao"] });
        const scale = saved.scales[0];
        expect(scale.contacts.map((contact) => contact.contactId)).toEqual(["ana", "joao"]);
        expect(scale.confirmedAt).toBeNull();
        expect(saved.proposal?.updatedAt).toBe(updatedAt);
    });

    it("confirmar e salvar o mesmo conjunto, ou a ordem inversa, mantém o OK", () => {
        const saved = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana", "joao"] });
        const confirmed = confirmTeam(saved, {
            serviceId: "srv-1",
            dateEventIds: ["sexta"],
            contactIds: ["ana", "joao"],
            versions: { sexta: saved.scales[0].version },
            userId: "user-1",
            confirmedAt: "2026-12-11T15:00:00.000Z",
        });
        const again = saveTeam(confirmed, { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["joao", "ana"] });
        expect(again.scales[0].confirmedAt).toBe("2026-12-11T15:00:00.000Z");
        expect(again.scales[0].version).toBe(confirmed.scales[0].version);
        expect(again.scales[0].contacts.map((contact) => contact.contactId)).toEqual(["joao", "ana"]);
    });

    it("trocar uma pessoa reabre só aquela data", () => {
        let state = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana"] });
        state = saveTeam(state, { serviceId: "srv-1", dateEventId: "sabado", contactIds: ["ana"] });
        state = confirmTeam(state, {
            serviceId: "srv-1",
            dateEventIds: ["sexta", "sabado"],
            contactIds: ["ana"],
            versions: { sexta: state.scales[0].version, sabado: state.scales[1].version },
            userId: "user-1",
            confirmedAt: "2026-12-11T15:00:00.000Z",
        });
        state = saveTeam(state, { serviceId: "srv-1", dateEventId: "sabado", contactIds: ["bia"] });
        const friday = state.scales.find((scale) => scale.dateEventId === "sexta");
        const saturday = state.scales.find((scale) => scale.dateEventId === "sabado");
        expect(friday?.confirmedAt).toBe("2026-12-11T15:00:00.000Z");
        expect(saturday?.confirmedAt).toBeNull();
    });

    it("seleção vazia salva e não confirma", () => {
        const saved = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: [] });
        expect(saved.scales[0].contacts).toEqual([]);
        expect(saved.scales[0].confirmedAt).toBeNull();
        expect(() => confirmTeam(saved, {
            serviceId: "srv-1",
            dateEventIds: ["sexta"],
            contactIds: [],
            versions: { sexta: saved.scales[0].version },
            userId: "user-1",
        })).toThrow(HttpBadRequestError);
    });

    it("confirmar várias datas só grava as nomeadas quando o conjunto é o mesmo", () => {
        let state = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana", "joao"] });
        state = saveTeam(state, { serviceId: "srv-1", dateEventId: "sabado", contactIds: ["ana", "joao"] });
        state = confirmTeam(state, {
            serviceId: "srv-1",
            dateEventIds: ["sexta"],
            contactIds: ["ana", "joao"],
            versions: { sexta: state.scales.find((scale) => scale.dateEventId === "sexta")!.version },
            userId: "user-1",
            confirmedAt: "2026-12-11T15:00:00.000Z",
        });
        expect(state.scales.find((scale) => scale.dateEventId === "sexta")?.confirmedAt).toBeTruthy();
        expect(state.scales.find((scale) => scale.dateEventId === "sabado")?.confirmedAt).toBeNull();
    });

    it("composição obsoleta responde 409 com a atual e não grava OK", () => {
        const saved = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana", "joao"] });
        const changed = saveTeam(saved, { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["bia"] });
        expect(() => confirmTeam(changed, {
            serviceId: "srv-1",
            dateEventIds: ["sexta"],
            contactIds: ["ana", "joao"],
            versions: { sexta: saved.scales[0].version },
            userId: "user-1",
        })).toThrow(PreparationConflictError);
        try {
            confirmTeam(changed, {
                serviceId: "srv-1",
                dateEventIds: ["sexta"],
                contactIds: ["ana", "joao"],
                versions: { sexta: saved.scales[0].version },
                userId: "user-1",
            });
        } catch (error) {
            expect(error).toBeInstanceOf(PreparationConflictError);
            expect((error as PreparationConflictError).current).toEqual([
                { dateEventId: "sexta", contactIds: ["bia"], version: changed.scales[0].version },
            ]);
        }
        expect(changed.scales[0].confirmedAt).toBeNull();
    });

    it("uma data confirmada e outra pendente contam como 1 de 2", () => {
        let state = saveTeam(base(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana"] });
        state = saveTeam(state, { serviceId: "srv-1", dateEventId: "sabado", contactIds: ["joao"] });
        state = confirmTeam(state, {
            serviceId: "srv-1",
            dateEventIds: ["sexta"],
            contactIds: ["ana"],
            versions: { sexta: state.scales.find((scale) => scale.dateEventId === "sexta")!.version },
            userId: "user-1",
        });
        expect(confirmationCount(state, "srv-1")).toEqual({ confirmed: 1, applicable: 2 });
        expect(state.indications).toEqual(base().indications);
        expect(state.tasks).toEqual(base().tasks);
    });
});
