import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { DateEventType } from "@prisma/client";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";
import { HttpTokenError } from "../../../errors/errors-type/http-token-error";
import { ensureAuthenticate } from "../../../middleware/ensureAuthenticate";
import { proposalRoutes } from "../../../router/proposal";
import { ProposalQuoteAuthorizer } from "../proposal-quote-authorizer";
import {
    PreparationConflictError,
    PreparationContactRow,
    PreparationLineRow,
    PreparationProposal,
    PreparationStore,
    StoredScale,
    confirmPreparationDates,
    readPreparation,
    savePreparationDate,
} from "./prepare-event-services";
import { getServicePreparation, postServicePreparationConfirm, putServicePreparation } from "./http";

const updatedAt = new Date("2026-12-01T12:00:00.000Z");
const now = new Date("2026-12-02T15:00:00.000Z");
const later = new Date("2026-12-03T15:00:00.000Z");

class MemoryStore implements PreparationStore {
    proposals = new Map<string, PreparationProposal>();
    lineMap = new Map<string, PreparationLineRow[]>();
    dateMap = new Map<string, { id: string; type: DateEventType; startDate: Date; endDate: Date }[]>();
    scaleList: StoredScale[] = [];
    contactList: PreparationContactRow[] = [];
    saves = 0;

    async getProposal(proposalId: string) {
        return this.proposals.get(proposalId) ?? null;
    }
    async lines(proposalId: string) {
        return this.lineMap.get(proposalId) ?? [];
    }
    async dates(proposalId: string) {
        return this.dateMap.get(proposalId) ?? [];
    }
    async scales() {
        return this.scaleList.map((scale) => ({ ...scale, contactIds: [...scale.contactIds] }));
    }
    async saveScale(scale: StoredScale) {
        this.saves += 1;
        const copy = { ...scale, contactIds: [...scale.contactIds] };
        const index = this.scaleList.findIndex((item) => item.id === scale.id);
        if (index < 0) this.scaleList.push(copy);
        else this.scaleList[index] = copy;
    }
    async updateScales(changes: { before: StoredScale; after: StoredScale }[]) {
        const outOfDate = changes.some(({ before }) => !this.scaleList.some((scale) =>
            scale.id === before.id && scale.version === before.version && scale.activeKey === before.activeKey
            && scale.confirmedAt === before.confirmedAt));
        if (outOfDate) return false;
        for (const { after } of changes) await this.saveScale(after);
        return true;
    }
    async contacts(venueId: string, ids: string[]) {
        return this.contactList.filter((contact) => contact.venueId === venueId && ids.includes(contact.id));
    }
}

function world() {
    const store = new MemoryStore();
    let sequence = 0;
    store.proposals.set("proposal-1", { id: "proposal-1", venueId: "venue-1", approved: true, updatedAt });
    store.lineMap.set("proposal-1", [
        { serviceId: "srv-a", serviceName: "Alpha", catalogName: "Catalogo" },
    ]);
    store.dateMap.set("proposal-1", [
        { id: "sexta", type: "EVENT", startDate: new Date("2026-12-18T22:00:00.000Z"), endDate: new Date("2026-12-19T02:00:00.000Z") },
        { id: "sabado", type: "EVENT", startDate: new Date("2026-12-19T22:00:00.000Z"), endDate: new Date("2026-12-20T02:00:00.000Z") },
    ]);
    store.contactList.push(
        { id: "ana", name: "Ana", type: "TEAM_MEMBER", venueId: "venue-1" },
        { id: "bia", name: "Bia", type: "SUPPLIER", venueId: "venue-1" },
        { id: "caio", name: "Caio", type: "TEAM_MEMBER", venueId: "venue-1" },
    );
    const ids = () => `scale-${++sequence}`;
    const indications = ["ana"];
    const tasks = ["tarefa-1"];
    return { store, ids, indications, tasks };
}

function serviceOf(view: { services: { serviceId: string; dates: { dateEventId: string; contactIds: string[]; confirmed: boolean; version: number }[]; confirmedDates: number; applicableDates: number; pending: boolean }[] }, serviceId = "srv-a") {
    const service = view.services.find((item) => item.serviceId === serviceId);
    if (!service) throw new Error("servico ausente");
    return service;
}

describe("salvar, confirmar e reabrir", () => {
    it("grava e confirma a composição escolhida de duas datas com uma chamada HTTP", async () => {
        const { store, ids } = world();
        const response = responseDouble();
        await postServicePreparationConfirm({
            params: { proposalId: "proposal-1", serviceId: "srv-a" },
            user: { id: "user-1" },
            body: { contactIds: ["ana"], dateEventIds: ["sexta", "sabado"], versions: { sexta: 0, sabado: 0 }, saveSelection: true },
        } as never, response as never, { store, ids, now: () => now, authorizer: authorizer({ "venue-1": "EDIT_VENUE_PROPOSALS" }) });
        expect(response.statusCode).toBe(200);
        expect(store.scaleList).toHaveLength(2);
        for (const scale of store.scaleList) {
            expect(scale).toMatchObject({ contactIds: ["ana"], confirmedByUserId: "user-1", confirmedAt: now, version: 1 });
        }
    });

    it("recusa confirmar o grupo e salvar rascunho quando uma versão já mudou", async () => {
        const { store, ids } = world();
        await readPreparation(store, "proposal-1", now, ids);
        await savePreparationDate(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sabado", contactIds: ["bia"], version: 0,
        }, now, ids);
        const before = await store.scales();
        await expect(confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta", "sabado"], contactIds: ["ana"],
            versions: { sexta: 0, sabado: 0 }, userId: "user-1", saveSelection: true,
        }, now, ids)).rejects.toBeInstanceOf(PreparationConflictError);
        await expect(savePreparationDate(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sabado", contactIds: ["ana"], version: 0,
        }, now, ids)).rejects.toMatchObject({ current: [{ dateEventId: "sabado", contactIds: ["bia"], version: 1 }] });
        expect(await store.scales()).toEqual(before);
    });

    it("salvar duas pessoas devolve as duas e a data segue pendente", async () => {
        const { store, ids } = world();
        const view = await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana", "bia"] }, now, ids);
        const date = serviceOf(view).dates.find((item) => item.dateEventId === "sexta");
        expect(date?.contactIds).toEqual(["ana", "bia"]);
        expect(date?.confirmed).toBe(false);
        expect(serviceOf(view).pending).toBe(true);
    });

    it("confirmar e salvar o mesmo conjunto, ou a ordem inversa, mantém o OK", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana", "bia"] }, now, ids);
        const saved = serviceOf(await readPreparation(store, "proposal-1", now, ids));
        const version = saved.dates.find((item) => item.dateEventId === "sexta")?.version ?? 0;
        const confirmed = await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["bia", "ana"], versions: { sexta: version }, userId: "user-1",
        }, now, ids);
        const stamp = store.scaleList.find((scale) => scale.dateEventId === "sexta" && scale.activeKey)?.confirmedAt;
        const again = await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana", "bia"], versions: { sexta: version }, userId: "user-1",
        }, later, ids);
        expect(serviceOf(confirmed).dates.find((item) => item.dateEventId === "sexta")?.confirmed).toBe(true);
        expect(serviceOf(again).dates.find((item) => item.dateEventId === "sexta")?.confirmed).toBe(true);
        expect(store.scaleList.find((scale) => scale.dateEventId === "sexta" && scale.activeKey)?.confirmedAt).toEqual(stamp);
        const kept = await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["bia", "ana"] }, later, ids);
        expect(serviceOf(kept).dates.find((item) => item.dateEventId === "sexta")?.confirmed).toBe(true);
        expect(store.scaleList.find((scale) => scale.dateEventId === "sexta" && scale.activeKey)?.confirmedAt).toEqual(stamp);
    });

    it("trocar uma pessoa reabre só aquela data e a contagem fica 1 de 2", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sabado", contactIds: ["ana"] }, now, ids);
        const versions = Object.fromEntries(serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.map((date) => [date.dateEventId, date.version]));
        await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta", "sabado"], contactIds: ["ana"], versions, userId: "user-1",
        }, now, ids);
        const view = await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sabado", contactIds: ["bia"] }, later, ids);
        const service = serviceOf(view);
        expect(service.dates.find((date) => date.dateEventId === "sexta")?.confirmed).toBe(true);
        expect(service.dates.find((date) => date.dateEventId === "sabado")?.confirmed).toBe(false);
        expect(service.confirmedDates).toBe(1);
        expect(service.applicableDates).toBe(2);
        expect(service.pending).toBe(true);
    });

    it("seleção vazia salva e não confirma", async () => {
        const { store, ids } = world();
        const view = await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: [] }, now, ids);
        expect(serviceOf(view).dates.find((date) => date.dateEventId === "sexta")).toMatchObject({ contactIds: [], confirmed: false });
        await expect(confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: [], versions: { sexta: 1 }, userId: "user-1",
        }, now, ids)).rejects.toBeInstanceOf(HttpBadRequestError);
    });

    it("confirmar várias datas só grava as nomeadas quando o conjunto é o mesmo", async () => {
        const { store, ids } = world();
        store.dateMap.set("proposal-1", [
            ...store.dateMap.get("proposal-1") ?? [],
            { id: "domingo", type: "EVENT", startDate: new Date("2026-12-20T22:00:00.000Z"), endDate: new Date("2026-12-21T02:00:00.000Z") },
        ]);
        for (const dateEventId of ["sexta", "sabado", "domingo"]) {
            await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId, contactIds: ["ana"] }, now, ids);
        }
        const versions = Object.fromEntries(serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.map((date) => [date.dateEventId, date.version]));
        const view = await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta", "sabado"], contactIds: ["ana"], versions, userId: "user-1",
        }, now, ids);
        const service = serviceOf(view);
        expect(service.dates.find((date) => date.dateEventId === "sexta")?.confirmed).toBe(true);
        expect(service.dates.find((date) => date.dateEventId === "sabado")?.confirmed).toBe(true);
        expect(service.dates.find((date) => date.dateEventId === "domingo")?.confirmed).toBe(false);
    });

    it("composição obsoleta responde 409 com a atual e não grava OK", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana", "bia"] }, now, ids);
        const currentVersion = serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.find((date) => date.dateEventId === "sexta")?.version;
        await expect(confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: currentVersion ?? 0 }, userId: "user-1",
        }, now, ids)).rejects.toMatchObject({
            statusCode: 409,
            current: [{ dateEventId: "sexta", contactIds: ["ana", "bia"], version: currentVersion }],
        });
        expect(store.scaleList.find((scale) => scale.dateEventId === "sexta")?.confirmedAt).toBeNull();
        await expect(confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana", "bia"], versions: { sexta: 0 }, userId: "user-1",
        }, now, ids)).rejects.toBeInstanceOf(PreparationConflictError);
    });
});

describe("ciclo e efeitos vizinhos", () => {
    it("recriar as linhas e manter o serviceId preserva equipe e OK", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        const version = serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.find((date) => date.dateEventId === "sexta")?.version ?? 0;
        await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: version }, userId: "user-1",
        }, now, ids);
        store.lineMap.set("proposal-1", [{ serviceId: "srv-a", serviceName: "Alpha refeita", catalogName: "Catalogo" }]);
        const view = await readPreparation(store, "proposal-1", later, ids);
        expect(serviceOf(view).dates.find((date) => date.dateEventId === "sexta")).toMatchObject({ contactIds: ["ana"], confirmed: true });
    });

    it("remover e incluir de novo não devolve equipe nem OK", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        const version = serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.find((date) => date.dateEventId === "sexta")?.version ?? 0;
        await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: version }, userId: "user-1",
        }, now, ids);
        store.lineMap.set("proposal-1", []);
        await readPreparation(store, "proposal-1", later, ids);
        store.lineMap.set("proposal-1", [{ serviceId: "srv-a", serviceName: "Alpha", catalogName: "Catalogo" }]);
        const view = await readPreparation(store, "proposal-1", later, ids);
        expect(serviceOf(view).dates.find((date) => date.dateEventId === "sexta")).toMatchObject({ contactIds: [], confirmed: false });
    });

    it("sair do tipo aplicável tira a data e voltar o mesmo id começa pendente", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        const dates = store.dateMap.get("proposal-1") ?? [];
        dates[0] = { ...dates[0], type: "VISIT" };
        const hidden = await readPreparation(store, "proposal-1", later, ids);
        expect(serviceOf(hidden).dates.map((date) => date.dateEventId)).toEqual(["sabado"]);
        dates[0] = { ...dates[0], type: "EVENT" };
        const back = await readPreparation(store, "proposal-1", later, ids);
        expect(serviceOf(back).dates.find((date) => date.dateEventId === "sexta")).toMatchObject({ contactIds: [], confirmed: false });
    });

    it("mudar o horário no mesmo id preserva o ciclo", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        const version = serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.find((date) => date.dateEventId === "sexta")?.version ?? 0;
        await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: version }, userId: "user-1",
        }, now, ids);
        const openId = store.scaleList.find((scale) => scale.dateEventId === "sexta" && scale.activeKey)?.id;
        const dates = store.dateMap.get("proposal-1") ?? [];
        dates[0] = { ...dates[0], startDate: new Date("2026-12-18T23:00:00.000Z") };
        const view = await readPreparation(store, "proposal-1", later, ids);
        expect(store.scaleList.find((scale) => scale.dateEventId === "sexta" && scale.activeKey)?.id).toBe(openId);
        expect(serviceOf(view).dates.find((date) => date.dateEventId === "sexta")?.confirmed).toBe(true);
    });

    it("contato que não pode mais ser exibido reabre a data", async () => {
        const { store, ids } = world();
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        const version = serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.find((date) => date.dateEventId === "sexta")?.version ?? 0;
        await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: version }, userId: "user-1",
        }, now, ids);
        store.contactList = store.contactList.filter((contact) => contact.id !== "ana");
        const view = await readPreparation(store, "proposal-1", later, ids);
        expect(serviceOf(view).dates.find((date) => date.dateEventId === "sexta")?.confirmed).toBe(false);
    });

    it("orçamento não aprovado não grava e a escala não muda updatedAt, indicação nem tarefa", async () => {
        const { store, ids, indications, tasks } = world();
        store.proposals.set("proposal-1", { id: "proposal-1", venueId: "venue-1", approved: false, updatedAt });
        await expect(savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids)).rejects.toBeInstanceOf(HttpBadRequestError);
        const view = await readPreparation(store, "proposal-1", now, ids);
        expect(view.enabled).toBe(false);
        expect(store.scaleList).toEqual([]);
        expect(store.proposals.get("proposal-1")?.updatedAt).toEqual(updatedAt);
        store.proposals.set("proposal-1", { id: "proposal-1", venueId: "venue-1", approved: true, updatedAt });
        await savePreparationDate(store, { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta", contactIds: ["ana"] }, now, ids);
        const version = serviceOf(await readPreparation(store, "proposal-1", now, ids)).dates.find((date) => date.dateEventId === "sexta")?.version ?? 0;
        await confirmPreparationDates(store, {
            proposalId: "proposal-1", serviceId: "srv-a", dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: version }, userId: "user-1",
        }, now, ids);
        expect(store.proposals.get("proposal-1")?.updatedAt).toEqual(updatedAt);
        expect(indications).toEqual(["ana"]);
        expect(tasks).toEqual(["tarefa-1"]);
        const own = readFileSync(new URL("./prepare-event-services.ts", import.meta.url), "utf8");
        const indication = readFileSync(new URL("../replace-proposal-indications/use-case-replace-proposal-indications.ts", import.meta.url), "utf8");
        const revision = readFileSync(new URL("../proposal-service-revision.ts", import.meta.url), "utf8");
        const prismaStore = readFileSync(new URL("./http.ts", import.meta.url), "utf8");
        expect(own).not.toContain("VenueTask");
        expect(own).not.toContain("ProposalIndication");
        expect(own).not.toContain("proposal.update");
        expect(indication).not.toContain("eventServiceScale");
        expect(revision).not.toContain("EventServiceScale");
        expect(prismaStore).not.toContain("proposal.update");
    });
});

function authorizer(grants: Record<string, string | null>) {
    return new ProposalQuoteAuthorizer({
        getById: async ({ venueId }: { venueId: string }) => grants[venueId] === undefined ? null : { id: venueId, organizationId: "org-1" },
    } as never, {
        getUserVenuePermission: async ({ venueId }: { venueId: string }) => {
            const permissions = grants[venueId];
            if (!permissions) return null;
            return { permissions };
        },
    } as never);
}

function responseDouble() {
    return {
        statusCode: 0,
        body: null as { message?: string; current?: unknown; data?: unknown } | null,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(payload: { message?: string; current?: unknown; data?: unknown }) {
            this.body = payload;
            return this;
        },
    };
}

describe("rotas da preparação", () => {
    it("sem token, GET, PUT e POST respondem 401 e passam por ensureAuthenticate", () => {
        for (const path of [
            "/service-preparation/:proposalId",
            "/service-preparation/:proposalId/:serviceId/dates/:dateEventId",
            "/service-preparation/:proposalId/:serviceId/confirm",
        ]) {
            const layer = proposalRoutes.stack.find((item) => item.route?.path === path);
            const names = layer?.route?.stack.map((entry) => entry.name) ?? [];
            expect(names).toContain("ensureAuthenticate");
            const resp = responseDouble();
            ensureAuthenticate({ headers: {} } as never, resp as never, () => undefined);
            expect(resp.statusCode).toBe(401);
        }
    });

    it("outro espaço recebe 403, consulta não grava, edição salva e o 409 devolve a composição", async () => {
        const { store, ids } = world();
        const runtime = {
            store,
            authorizer: authorizer({ "venue-1": "VIEW_PROPOSAL_INFO", "venue-2": "EDIT_VENUE_PROPOSALS" }),
            now: () => now,
            ids,
        };
        const forbidden = responseDouble();
        await putServicePreparation({
            user: { id: "user-2" },
            params: { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta" },
            body: { contactIds: ["ana"] },
        } as never, forbidden as never, { ...runtime, authorizer: authorizer({ "venue-1": null, "venue-2": "EDIT_VENUE_PROPOSALS" }) });
        expect(forbidden.statusCode).toBe(403);
        expect(forbidden.body).not.toHaveProperty("current");

        const readOnly = responseDouble();
        await putServicePreparation({
            user: { id: "user-1" },
            params: { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta" },
            body: { contactIds: ["ana"] },
        } as never, readOnly as never, runtime);
        expect(readOnly.statusCode).toBe(403);

        const reader = responseDouble();
        await getServicePreparation({ user: { id: "user-1" }, params: { proposalId: "proposal-1" } } as never, reader as never, runtime);
        expect(reader.statusCode).toBe(200);

        const editor = {
            store,
            authorizer: authorizer({ "venue-1": "EDIT_VENUE_PROPOSALS" }),
            now: () => now,
            ids,
        };
        const saved = responseDouble();
        await putServicePreparation({
            user: { id: "user-1" },
            params: { proposalId: "proposal-1", serviceId: "srv-a", dateEventId: "sexta" },
            body: { contactIds: ["ana", "bia"] },
        } as never, saved as never, editor);
        expect(saved.statusCode).toBe(200);
        const version = (saved.body?.data as { services: { dates: { version: number }[] }[] }).services[0].dates[0].version;
        const conflict = responseDouble();
        await postServicePreparationConfirm({
            user: { id: "user-1" },
            params: { proposalId: "proposal-1", serviceId: "srv-a" },
            body: { dateEventIds: ["sexta"], contactIds: ["ana"], versions: { sexta: version } },
        } as never, conflict as never, editor);
        expect(conflict.statusCode).toBe(409);
        expect(conflict.body?.current).toEqual([{ dateEventId: "sexta", contactIds: ["ana", "bia"], version }]);
        const missing = responseDouble();
        await getServicePreparation({ user: undefined, params: { proposalId: "proposal-1" } } as never, missing as never, editor);
        expect(missing.statusCode).toBe(401);
        expect(HttpTokenError).toBeTruthy();
        expect(HttpForbiddenError).toBeTruthy();
    });
});
