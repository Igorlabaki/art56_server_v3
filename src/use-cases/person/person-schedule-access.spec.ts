import { describe, expect, it, vi } from "vitest";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { proposalPublicLookup } from "../../functions/proposal-public-key";
import { PersonRepositoryInterface } from "../../repositories/interface/person-repository-interface";
import { ProposalRepositoryInterface } from "../../repositories/interface/proposal-repository-interface";
import { ScheduleRepositoryInterface } from "../../repositories/interface/schedule-repository-interface";
import { DeletePersonUseCase } from "./delete-person/use-case-delete-person";
import { ListPersonsUseCase } from "./list-person/use-case-list-person";
import { DeleteScheduleUseCase } from "../schedule/delete-schedule/use-case-delete-schedule";
import { ListSchedulesUseCase } from "../schedule/list-schedule/use-case-list-schedule";
import { DeletePersonController } from "./delete-person/controller-delete-person";
import { ListPersonController } from "./list-person/controller-list-person";

const proposalA = {
    id: "7a6974ae-d08f-4b9b-97a4-ccf3998aa7e7",
    publicCode: "k7m2abcd",
    completeClientName: "Maria Silva",
    guestNumber: 10,
    personList: [],
};

const proposalB = {
    id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    publicCode: "n4p5qrst",
    completeClientName: "Outra Pessoa",
    guestNumber: 10,
    personList: [],
};

const personA = { id: "person-a", proposalId: proposalA.id, name: "Ana", type: "GUEST" };
const personB = { id: "person-b", proposalId: proposalB.id, name: "Bruno", type: "GUEST" };
const scheduleA = { id: "schedule-a", proposalId: proposalA.id, name: "Cerimonia" };
const scheduleB = { id: "schedule-b", proposalId: proposalB.id, name: "Jantar" };

function proposalRepository() {
    const rows = [proposalA, proposalB];
    return {
        getById: vi.fn(async (key: string) => {
            const lookup = proposalPublicLookup(key);
            if (!lookup) return null;
            return rows.find((row) => lookup.kind === "id" ? row.id === lookup.id : row.publicCode === lookup.code) ?? null;
        }),
    } as unknown as ProposalRepositoryInterface;
}

function personRepository() {
    const rows = [personA, personB];
    return {
        list: vi.fn(async ({ proposalId }: { proposalId?: string }) => rows.filter((row) => row.proposalId === proposalId)),
        getById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
        delete: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
    } as unknown as PersonRepositoryInterface;
}

function scheduleRepository() {
    const rows = [scheduleA, scheduleB];
    return {
        list: vi.fn(async ({ proposalId }: { proposalId?: string }) => rows.filter((row) => row.proposalId === proposalId)),
        getById: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
        delete: vi.fn(async (id: string) => rows.find((row) => row.id === id) ?? null),
    } as unknown as ScheduleRepositoryInterface;
}

function responseDouble() {
    return {
        statusCode: 0,
        body: null as Record<string, unknown> | null,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: Record<string, unknown>) {
            this.body = body;
            return this;
        },
    };
}

describe("acesso público de pessoas e programação pela chave da proposta", () => {
    it("lista com a chave certa e isola a chave de outra proposta", async () => {
        const people = personRepository();
        const schedules = scheduleRepository();
        const proposals = proposalRepository();

        const personList = await new ListPersonsUseCase(people, proposals).execute({ proposalId: proposalA.publicCode, type: "GUEST" });
        expect(personList.data.personList).toEqual([personA]);

        const otherPeople = await new ListPersonsUseCase(people, proposals).execute({ proposalId: proposalB.id, type: "GUEST" });
        expect(otherPeople.data.personList).toEqual([personB]);
        expect(otherPeople.data.personList).not.toEqual(expect.arrayContaining([personA]));

        const scheduleList = await new ListSchedulesUseCase(schedules, proposals).execute({ proposalId: proposalA.id });
        expect(scheduleList.data.scheduleList).toEqual([scheduleA]);
    });

    it("recusa apagar filho de outra proposta", async () => {
        const people = personRepository();
        const schedules = scheduleRepository();
        const proposals = proposalRepository();

        await expect(new DeletePersonUseCase(people, proposals).execute({ personId: personA.id, proposalId: proposalB.publicCode }))
            .rejects.toBeInstanceOf(HttpResourceNotFoundError);
        expect(people.delete).not.toHaveBeenCalled();

        await expect(new DeleteScheduleUseCase(schedules, proposals).execute({ scheduleId: scheduleA.id, proposalId: proposalB.id }))
            .rejects.toBeInstanceOf(HttpResourceNotFoundError);
        expect(schedules.delete).not.toHaveBeenCalled();
    });

    it("recusa chamada pública sem chave com 404 e sem PII", async () => {
        const people = personRepository();
        const proposals = proposalRepository();
        const list = new ListPersonController(new ListPersonsUseCase(people, proposals));
        const remove = new DeletePersonController(new DeletePersonUseCase(people, proposals));

        const listRes = responseDouble();
        await list.handle({ query: { type: "GUEST" } } as never, listRes as never);
        expect(listRes.statusCode).toBe(404);
        expect(JSON.stringify(listRes.body)).not.toContain("Ana");

        const deleteRes = responseDouble();
        await remove.handle({ params: { personId: personA.id }, query: {}, body: {} } as never, deleteRes as never);
        expect(deleteRes.statusCode).toBe(404);
        expect(people.delete).not.toHaveBeenCalled();
        expect(JSON.stringify(deleteRes.body)).not.toContain("Ana");
    });
});
