import { describe, expect, it } from "vitest";
import { PreparationDisabledError } from "./errors";
import { confirmTeam, reconcileScales, saveTeam, type PreparationState } from "./state";

const updatedAt = "2026-12-11T12:00:00.000Z";

function ready(): PreparationState {
    let state: PreparationState = {
        proposal: { id: "prop-1", venueId: "venue-1", approved: true, updatedAt },
        dates: [
            { id: "sexta", type: "EVENT", startDate: new Date("2026-12-11T22:00:00.000Z"), endDate: new Date("2026-12-12T04:00:00.000Z") },
        ],
        lines: [{ lineId: "line-1", serviceId: "srv-1", serviceName: "Serviço A", catalogName: "Catálogo A" }],
        contacts: [{ id: "ana", venueId: "venue-1", type: "TEAM_MEMBER", name: "Ana" }],
        scales: [],
        indications: [{ proposalId: "prop-1", contactId: "ana" }],
        tasks: [{ id: "task-1", status: "OPEN" }],
    };
    state = saveTeam(state, { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana"] });
    return confirmTeam(state, {
        serviceId: "srv-1",
        dateEventIds: ["sexta"],
        contactIds: ["ana"],
        versions: { sexta: state.scales[0].version },
        userId: "user-1",
        confirmedAt: "2026-12-11T15:00:00.000Z",
    });
}

describe("ciclo da escala", () => {
    it("recriar as linhas e manter o serviceId preserva equipe e OK", () => {
        const state = ready();
        state.lines = [{ lineId: "line-nova", serviceId: "srv-1", serviceName: "Serviço A", catalogName: "Catálogo A" }];
        const reconciled = reconcileScales(state);
        expect(reconciled.scales).toHaveLength(1);
        expect(reconciled.scales[0].activeKey).toBe("prop-1:srv-1:sexta");
        expect(reconciled.scales[0].confirmedAt).toBe("2026-12-11T15:00:00.000Z");
        expect(reconciled.scales[0].contacts.map((contact) => contact.contactId)).toEqual(["ana"]);
    });

    it("remover e incluir de novo não devolve equipe nem OK", () => {
        const removed = reconcileScales({ ...ready(), lines: [] });
        expect(removed.scales[0].activeKey).toBeNull();
        expect(removed.scales[0].endedAt).toBeTruthy();
        const returned = reconcileScales({
            ...removed,
            lines: [{ lineId: "line-2", serviceId: "srv-1", serviceName: "Serviço A", catalogName: "Catálogo A" }],
        });
        const open = returned.scales.find((scale) => scale.activeKey);
        expect(open?.contacts).toEqual([]);
        expect(open?.confirmedAt).toBeNull();
        expect(open?.cycle).toBe(2);
        expect(returned.scales.find((scale) => scale.cycle === 1)?.confirmedAt).toBe("2026-12-11T15:00:00.000Z");
    });

    it("sair do tipo aplicável tira a data e voltar o mesmo id começa pendente", () => {
        const left = reconcileScales({
            ...ready(),
            dates: [{ id: "sexta", type: "VISIT", startDate: new Date("2026-12-11T22:00:00.000Z"), endDate: new Date("2026-12-12T04:00:00.000Z") }],
        });
        expect(left.scales[0].activeKey).toBeNull();
        const back = reconcileScales({
            ...left,
            dates: [{ id: "sexta", type: "EVENT", startDate: new Date("2026-12-11T22:00:00.000Z"), endDate: new Date("2026-12-12T04:00:00.000Z") }],
        });
        const open = back.scales.find((scale) => scale.activeKey);
        expect(open?.confirmedAt).toBeNull();
        expect(open?.contacts).toEqual([]);
        expect(open?.id).not.toBe(back.scales[0].id);
    });

    it("mudar o horário no mesmo id preserva o ciclo", () => {
        const state = ready();
        state.dates = [{ id: "sexta", type: "EVENT", startDate: new Date("2026-12-11T23:00:00.000Z"), endDate: new Date("2026-12-12T05:00:00.000Z") }];
        const reconciled = reconcileScales(state);
        expect(reconciled.scales).toHaveLength(1);
        expect(reconciled.scales[0].confirmedAt).toBe("2026-12-11T15:00:00.000Z");
        expect(reconciled.scales[0].activeKey).toBe("prop-1:srv-1:sexta");
    });

    it("contato que não pode mais ser exibido reabre a data", () => {
        const state = ready();
        state.contacts = [];
        const reconciled = reconcileScales(state);
        expect(reconciled.scales[0].activeKey).toBeTruthy();
        expect(reconciled.scales[0].confirmedAt).toBeNull();
        expect(reconciled.scales[0].contacts.map((contact) => contact.contactId)).toEqual(["ana"]);
    });

    it("orçamento não aprovado não grava e salvar não muda updatedAt", () => {
        const state = ready();
        state.proposal = { ...state.proposal!, approved: false };
        expect(() => saveTeam(state, { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana"] })).toThrow(PreparationDisabledError);
        const saved = saveTeam(ready(), { serviceId: "srv-1", dateEventId: "sexta", contactIds: ["ana"] });
        expect(saved.proposal?.updatedAt).toBe(updatedAt);
    });

    it("trocar indicações não altera a escala e confirmar não altera a tarefa", () => {
        const state = ready();
        const indications = [{ proposalId: "prop-1", contactId: "outro" }];
        const reconciled = reconcileScales({ ...state, indications });
        expect(reconciled.scales[0].contacts.map((contact) => contact.contactId)).toEqual(["ana"]);
        expect(reconciled.indications).toEqual(indications);
        const confirmed = confirmTeam(reconciled, {
            serviceId: "srv-1",
            dateEventIds: ["sexta"],
            contactIds: ["ana"],
            versions: { sexta: reconciled.scales[0].version },
            userId: "user-1",
            confirmedAt: "2026-12-11T15:00:00.000Z",
        });
        expect(confirmed.tasks).toEqual([{ id: "task-1", status: "OPEN" }]);
    });
});
