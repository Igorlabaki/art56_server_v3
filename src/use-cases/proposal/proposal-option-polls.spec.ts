import { beforeEach, describe, expect, it, vi } from "vitest";
import { managePoll, managePublicOptionPoll, projectPollOption, readPublicOptionPoll, writePublicPollVote } from "./proposal-option-polls";
import { publishedProposal, readPublicProposalOptions } from "./proposal-options";

const db = vi.hoisted(() => ({
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    proposalOptionPoll: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    proposalOptionPollVote: { findUnique: vi.fn(), groupBy: vi.fn(), upsert: vi.fn() },
}));
vi.mock("../../services/prisma-client", () => ({ default: db }));
vi.mock("./proposal-options", () => ({
    publishedProposal: vi.fn(), readPublicProposalOptions: vi.fn(),
}));

describe("enquete do orçamento", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        db.$transaction.mockImplementation((run) => run(db));
        db.proposalOptionPoll.findUnique.mockResolvedValue({
            proposalId: "proposal", revision: 3, options: [{ id: "a" }, { id: "b" }],
        });
        db.proposalOptionPollVote.groupBy.mockResolvedValue([]);
        db.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
            strings.join("").includes("proposal_option_set")
                ? [{ publishedRevision: 3, selectedOptionId: null }]
                : [{ id: "poll" }]);
    });

    it("só projeta o total na votação quando habilitado", () => {
        const option = {
            id: "a", name: "Sábado", startDate: "2026-12-12", endDate: "2026-12-12",
            guestNumber: 50, extraHourCourtesyQuantity: 0, totalAmount: 5000, basePrice: 4500,
            services: [{ name: "Recepção", courtesyQuantity: 1, unitPrice: 500 }],
        } as Parameters<typeof projectPollOption>[0];
        expect(projectPollOption(option, false)).not.toHaveProperty("totalAmount");
        expect(projectPollOption(option, true)).toMatchObject({
            totalAmount: 5000, services: [{ name: "Recepção", courtesyQuantity: 1 }],
        });
        expect(JSON.stringify(projectPollOption(option, true))).not.toMatch(/basePrice|unitPrice/);
    });

    it("consulta a enquete pelo link do orçamento mesmo em uma publicação antiga", async () => {
        vi.mocked(publishedProposal).mockResolvedValue({
            id: "proposal", optionSet: { publishedRevision: 3, published: [{ confirmationLink: true }] },
        } as Awaited<ReturnType<typeof publishedProposal>>);
        db.proposalOptionPoll.findFirst.mockResolvedValue(null);
        const request = managePoll.parse({ action: "status", revision: 3 });
        await expect(managePublicOptionPoll("orcamento-publicado", request)).resolves.toBeNull();
        expect(publishedProposal).toHaveBeenCalledWith("orcamento-publicado");
    });

    it("troca a opção do mesmo navegador com a mesma chave de voto", async () => {
        await writePublicPollVote("poll", { voter: "browser", optionId: "a" });
        await writePublicPollVote("poll", { voter: "browser", optionId: "b" });
        const [first, second] = db.proposalOptionPollVote.upsert.mock.calls;
        expect(first[0].where).toEqual(second[0].where);
        expect(second[0].update).toEqual({ optionId: "b" });
    });

    it("mostra a opção comercial separada do voto individual, mesmo quando ela ficou fora da enquete", async () => {
        db.proposalOptionPoll.findUnique.mockResolvedValue({
            proposalId: "proposal", revision: 3, options: [{ id: "a", name: "Sábado" }],
            showPrices: false, deadline: null,
            proposal: { venue: { name: "Espaço" }, optionSet: { publishedRevision: 3, selectedOptionId: "b" } },
        });
        db.proposalOptionPollVote.findUnique.mockResolvedValue({ optionId: "a" });
        vi.mocked(readPublicProposalOptions).mockResolvedValue({
            revision: 3, selectedOptionId: "b", options: [{ id: "b", name: "Domingo" }],
        } as Awaited<ReturnType<typeof readPublicProposalOptions>>);

        await expect(readPublicOptionPoll("poll", "browser")).resolves.toMatchObject({
            closed: true, selectedOptionId: "a", confirmedOptionName: "Domingo",
            options: [{ id: "a", name: "Sábado" }],
        });
    });

    it.each([
        { votes: [3, 1], leadingOptionIds: ["a"], highestCount: 3 },
        { votes: [2, 2], leadingOptionIds: ["a", "b"], highestCount: 2 },
        { votes: [0, 0], leadingOptionIds: [], highestCount: 0 },
    ])("mostra o resultado público após encerrar com $votes votos", async ({ votes, leadingOptionIds, highestCount }) => {
        const poll = {
            id: "poll", revision: 3, options: [{ id: "a", name: "Sábado" }, { id: "b", name: "Domingo" }],
            closedAt: null, deadline: null, showPrices: false,
            proposal: { venue: { name: "Espaço" }, optionSet: { publishedRevision: 3, selectedOptionId: null } },
        };
        db.proposalOptionPoll.findUnique.mockResolvedValueOnce(poll)
            .mockResolvedValueOnce({ ...poll, closedAt: new Date() });
        db.proposalOptionPollVote.groupBy.mockResolvedValue(
            poll.options.flatMap(({ id }, i) => votes[i] ? [{ optionId: id, _count: { _all: votes[i] } }] : []),
        );

        expect(await readPublicOptionPoll("poll")).not.toHaveProperty("result");
        expect(db.proposalOptionPollVote.groupBy).not.toHaveBeenCalled();
        expect(await readPublicOptionPoll("poll")).toMatchObject({ closed: true, result: { leadingOptionIds, highestCount } });
    });

    it("reabre a mesma enquete com os votos anteriores e remove o prazo vencido", async () => {
        const pollId = "abcdefghijklmnopqrstuvwx";
        const previous = {
            id: pollId, revision: 3, closedAt: new Date(0), deadline: new Date(0),
            activeKey: null, options: [{ id: "a" }, { id: "b" }],
        };
        vi.mocked(publishedProposal).mockResolvedValue({
            id: "proposal", optionSet: { publishedRevision: 3, published: [], selectedOptionId: null },
        } as Awaited<ReturnType<typeof publishedProposal>>);
        db.proposalOptionPoll.findFirst.mockResolvedValue(previous);
        db.proposalOptionPoll.findUnique.mockResolvedValue(null);
        db.proposalOptionPoll.update.mockResolvedValue({
            ...previous, closedAt: null, deadline: null, activeKey: "proposal",
        });
        db.proposalOptionPollVote.groupBy.mockResolvedValue([{ optionId: "a", _count: { _all: 2 } }]);

        const request = managePoll.parse({ action: "reopen", revision: 3, pollId });
        await expect(managePublicOptionPoll("orcamento-publicado", request)).resolves.toMatchObject({
            id: pollId, closed: false, deadline: null, canReopen: false, counts: { a: 2 },
        });
        expect(db.proposalOptionPoll.update).toHaveBeenCalledWith({
            where: { id: pollId }, data: { closedAt: null, activeKey: "proposal", deadline: null },
        });
        expect(db.proposalOptionPollVote.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { pollId } }));
    });

    it("recusa reabrir enquete de uma versão anterior", async () => {
        const pollId = "abcdefghijklmnopqrstuvwx";
        vi.mocked(publishedProposal).mockResolvedValue({
            id: "proposal", optionSet: { publishedRevision: 3, published: [], selectedOptionId: null },
        } as Awaited<ReturnType<typeof publishedProposal>>);
        db.proposalOptionPoll.findFirst.mockResolvedValue({ id: pollId, revision: 2 });
        const request = managePoll.parse({ action: "reopen", revision: 3, pollId });
        await expect(managePublicOptionPoll("orcamento-publicado", request)).rejects.toMatchObject({ statusCode: 409 });
        expect(db.proposalOptionPoll.update).not.toHaveBeenCalled();
    });

    it("recusa opção de fora e votação de uma revisão encerrada", async () => {
        await expect(writePublicPollVote("poll", { voter: "browser", optionId: "foreign" })).rejects.toMatchObject({ statusCode: 400 });
        db.$queryRaw.mockResolvedValueOnce([]);
        await expect(writePublicPollVote("poll", { voter: "browser", optionId: "a" })).rejects.toMatchObject({ statusCode: 409 });
        expect(db.proposalOptionPollVote.upsert).not.toHaveBeenCalled();
    });
});
