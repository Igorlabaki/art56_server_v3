import { describe, expect, it, vi } from "vitest";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { proposalPublicLookup } from "../../../functions/proposal-public-key";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { UpdateProposalPersonalInfoUseCase } from "./use-case-update-proposal-personal-info";

const proposalA = {
    id: "7a6974ae-d08f-4b9b-97a4-ccf3998aa7e7",
    publicCode: "k7m2abcd",
    completeClientName: "Maria Silva",
};

const proposalB = {
    id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    publicCode: "n4p5qrst",
    completeClientName: "Outra Pessoa",
};

const personal = {
    cpf: "12345678901",
    cep: "13000000",
    city: "Campinas",
    state: "SP",
    street: "Rua A",
    streetNumber: "10",
    neighborhood: "Centro",
    completeClientName: "Maria Silva",
    email: "maria@example.com",
};

function harness() {
    const rows = [proposalA, proposalB];
    const updates: string[] = [];
    const repository = {
        getById: vi.fn(async (key: string) => {
            const lookup = proposalPublicLookup(key);
            if (!lookup) return null;
            return rows.find((row) => lookup.kind === "id" ? row.id === lookup.id : row.publicCode === lookup.code) ?? null;
        }),
        updatePersonalInfo: vi.fn(async ({ proposalId }: { proposalId: string }) => {
            updates.push(proposalId);
            return rows.find((row) => row.id === proposalId) ?? null;
        }),
    } as unknown as ProposalRepositoryInterface;
    return { useCase: new UpdateProposalPersonalInfoUseCase(repository), updates };
}

describe("gravação pública dos dados pessoais pela chave do link", () => {
    it("grava com a chave da mesma proposta", async () => {
        const { useCase, updates } = harness();
        await useCase.execute({ proposalId: "maria-silva-k7m2abcd", data: personal });
        expect(updates).toEqual([proposalA.id]);
    });

    it("não grava com chave inválida nem com chave inexistente", async () => {
        const { useCase, updates } = harness();
        await expect(useCase.execute({ proposalId: "nao-e-chave", data: personal })).rejects.toBeInstanceOf(HttpResourceNotFoundError);
        await expect(useCase.execute({ proposalId: "zzzzzzzz", data: personal })).rejects.toBeInstanceOf(HttpResourceNotFoundError);
        expect(updates).toEqual([]);
    });

    it("a chave de outra proposta não grava na proposta A", async () => {
        const { useCase, updates } = harness();
        await useCase.execute({ proposalId: proposalB.publicCode, data: personal });
        expect(updates).toEqual([proposalB.id]);
        expect(updates).not.toContain(proposalA.id);
    });
});
