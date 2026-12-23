import { describe, expect, it, vi } from "vitest";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { proposalPublicLookup } from "../../functions/proposal-public-key";
import { PersonRepositoryInterface } from "../../repositories/interface/person-repository-interface";
import { ProposalRepositoryInterface } from "../../repositories/interface/proposal-repository-interface";
import { ScheduleRepositoryInterface } from "../../repositories/interface/schedule-repository-interface";
import { GetProposalByIdUseCase } from "../proposal/get-proposal-by-id/use-case-get-proposal-by-id";
import { UpdateProposalPersonalInfoUseCase } from "../proposal/update-personal-info-proposal/use-case-update-proposal-personal-info";
import { DeletePersonUseCase } from "./delete-person/use-case-delete-person";
import { ListPersonsUseCase } from "./list-person/use-case-list-person";
import { DeleteScheduleUseCase } from "../schedule/delete-schedule/use-case-delete-schedule";
import { ListSchedulesUseCase } from "../schedule/list-schedule/use-case-list-schedule";

const proposalA = {
    id: "7a6974ae-d08f-4b9b-97a4-ccf3998aa7e7",
    publicCode: "k7m2abcd",
    completeClientName: "Maria Silva",
    email: "maria@example.com",
    cpf: "12345678901",
    guestNumber: 10,
    personList: [],
    histories: [],
    payments: [],
    proposalServices: [],
};

const proposalB = {
    ...proposalA,
    id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    publicCode: "n4p5qrst",
    completeClientName: "Outra Pessoa",
    email: "outra@example.com",
    cpf: "10987654321",
};

const personB = { id: "person-b", proposalId: proposalB.id, name: "Bruno", type: "GUEST" };
const scheduleB = { id: "schedule-b", proposalId: proposalB.id, name: "Jantar" };

function proposalRepository() {
    const rows = [proposalA, proposalB];
    return {
        getById: vi.fn(async (key: string) => {
            const lookup = proposalPublicLookup(key);
            if (!lookup) return null;
            return rows.find((row) => lookup.kind === "id" ? row.id === lookup.id : row.publicCode === lookup.code) ?? null;
        }),
        updatePersonalInfo: vi.fn(async ({ proposalId }: { proposalId: string }) => rows.find((row) => row.id === proposalId) ?? null),
    } as unknown as ProposalRepositoryInterface;
}

describe("prova cruzada da chave pública da proposta", () => {
    it("chave de A não lê nem grava dados de B", async () => {
        const proposals = proposalRepository();
        const found = await new GetProposalByIdUseCase(proposals).execute({ proposalId: proposalA.publicCode });
        expect(found.data.id).toBe(proposalA.id);
        expect(found.data.email).not.toBe(proposalB.email);

        await new UpdateProposalPersonalInfoUseCase(proposals).execute({
            proposalId: proposalA.publicCode,
            data: {
                cpf: "12345678901",
                cep: "13000000",
                city: "Campinas",
                state: "SP",
                street: "Rua A",
                streetNumber: "10",
                neighborhood: "Centro",
                completeClientName: "Maria Silva",
                email: "maria@example.com",
            },
        });
        expect(proposals.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ proposalId: proposalA.id }));
        expect(proposals.updatePersonalInfo).not.toHaveBeenCalledWith(expect.objectContaining({ proposalId: proposalB.id }));
    });

    it("filho de B com chave de A é recusado", async () => {
        const proposals = proposalRepository();
        const people = {
            list: vi.fn(async ({ proposalId }: { proposalId?: string }) => proposalId === proposalA.id ? [] : [personB]),
            getById: vi.fn(async () => personB),
            delete: vi.fn(),
        } as unknown as PersonRepositoryInterface;
        const schedules = {
            list: vi.fn(async ({ proposalId }: { proposalId?: string }) => proposalId === proposalA.id ? [] : [scheduleB]),
            getById: vi.fn(async () => scheduleB),
            delete: vi.fn(),
        } as unknown as ScheduleRepositoryInterface;

        const listed = await new ListPersonsUseCase(people, proposals).execute({ proposalId: proposalA.id, type: "GUEST" });
        expect(listed.data.personList).toEqual([]);

        await expect(new DeletePersonUseCase(people, proposals).execute({ personId: personB.id, proposalId: proposalA.publicCode }))
            .rejects.toBeInstanceOf(HttpResourceNotFoundError);
        expect(people.delete).not.toHaveBeenCalled();

        const scheduleList = await new ListSchedulesUseCase(schedules, proposals).execute({ proposalId: proposalA.id });
        expect(scheduleList.data.scheduleList).toEqual([]);

        await expect(new DeleteScheduleUseCase(schedules, proposals).execute({ scheduleId: scheduleB.id, proposalId: proposalA.id }))
            .rejects.toBeInstanceOf(HttpResourceNotFoundError);
        expect(schedules.delete).not.toHaveBeenCalled();
    });
});
