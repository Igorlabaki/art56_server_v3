import { describe, expect, it, vi } from "vitest";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { ProposalRepositoryInterface } from "../../../repositories/interface/proposal-repository-interface";
import { proposalPublicLookup } from "../../../functions/proposal-public-key";
import { GetProposalByIdController } from "./controller-get-proposal-by-id";
import { GetProposalByIdUseCase } from "./use-case-get-proposal-by-id";

const proposalA = {
    id: "7a6974ae-d08f-4b9b-97a4-ccf3998aa7e7",
    publicCode: "k7m2abcd",
    completeClientName: "Maria Silva",
    email: "maria@example.com",
    cpf: "12345678901",
    histories: [{ id: "h1" }],
    payments: [{ id: "p1" }],
    personList: [{ id: "person-1" }],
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

function repository() {
    const rows = [proposalA, proposalB];
    return {
        getById: vi.fn(async (key: string) => {
            const lookup = proposalPublicLookup(key);
            if (!lookup) return null;
            return rows.find((row) => lookup.kind === "id" ? row.id === lookup.id : row.publicCode === lookup.code) ?? null;
        }),
    } as unknown as ProposalRepositoryInterface;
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

describe("leitura pública da proposta pela chave do link", () => {
    it("abre pelo UUID, pelo código e pelo rótulo com código", async () => {
        const useCase = new GetProposalByIdUseCase(repository());
        await expect(useCase.execute({ proposalId: proposalA.id })).resolves.toMatchObject({ data: { id: proposalA.id } });
        await expect(useCase.execute({ proposalId: proposalA.publicCode })).resolves.toMatchObject({ data: { id: proposalA.id } });
        await expect(useCase.execute({ proposalId: "maria-silva-k7m2abcd" })).resolves.toMatchObject({ data: { id: proposalA.id } });
    });

    it("recusa chave inválida e chave de outra proposta sem devolver PII", async () => {
        const useCase = new GetProposalByIdUseCase(repository());
        await expect(useCase.execute({ proposalId: "nao-e-chave" })).rejects.toBeInstanceOf(HttpResourceNotFoundError);
        await expect(useCase.execute({ proposalId: "zzzzzzzz" })).rejects.toBeInstanceOf(HttpResourceNotFoundError);

        const found = await useCase.execute({ proposalId: proposalB.publicCode });
        expect(found.data.id).toBe(proposalB.id);
        expect(found.data.id).not.toBe(proposalA.id);
    });

    it("a projeção pública continua sem histórico, pagamento e lista de pessoas", async () => {
        const controller = new GetProposalByIdController(new GetProposalByIdUseCase(repository()));
        const res = responseDouble();
        await controller.handle({ params: { proposalId: proposalA.publicCode } } as never, res as never);
        expect(res.statusCode).toBe(200);
        const data = (res.body as { data: Record<string, unknown> }).data;
        expect(data.histories).toEqual([]);
        expect(data.payments).toEqual([]);
        expect(data.personList).toEqual([]);
        expect(data.email).toBe(proposalA.email);
    });

    it("chave inválida no controller responde 404 sem PII", async () => {
        const controller = new GetProposalByIdController(new GetProposalByIdUseCase(repository()));
        const res = responseDouble();
        await controller.handle({ params: { proposalId: "invalida" } } as never, res as never);
        expect(res.statusCode).toBe(404);
        expect(JSON.stringify(res.body)).not.toContain(proposalA.email);
        expect(JSON.stringify(res.body)).not.toContain(proposalA.cpf);
    });
});
