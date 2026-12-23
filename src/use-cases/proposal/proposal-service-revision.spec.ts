import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    proposal: { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    proposalServiceRevision: { findFirst: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
}));
vi.mock("../../services/prisma-client", () => ({ default: db }));

import { acceptServiceRevision } from "./proposal-service-revision";

const proposalId = "41cc4833-49b1-4395-80e8-d7bb44ad20c7";
const revisionId = "dce96e7a-04d3-46c0-a794-b4a42966154f";
const updatedAt = new Date("2026-12-05T15:00:00Z");
const revision = {
    id: revisionId, acceptedAt: null, baseUpdatedAt: updatedAt,
    next: { totalAmount: 1200, discountAmount: 0, discountPercent: 0, serviceLines: [] },
};

describe("aceite de revisão comercial dos serviços", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        db.proposal.findUnique.mockResolvedValue({ id: proposalId });
        db.proposal.findFirst.mockResolvedValue(null);
        db.$transaction.mockImplementation((callback) => callback(db));
    });

    it("restringe a revisão ao orçamento do link", async () => {
        db.proposalServiceRevision.findFirst.mockResolvedValue(null);
        await expect(acceptServiceRevision(proposalId, revisionId)).rejects.toThrow();
        expect(db.proposalServiceRevision.findFirst).toHaveBeenCalledWith({ where: { id: revisionId, proposalId } });
        expect(db.proposal.updateMany).not.toHaveBeenCalled();
    });

    it("rejeita revisão substituída antes de alterar valores", async () => {
        db.proposalServiceRevision.findFirst.mockResolvedValueOnce(revision).mockResolvedValueOnce({ id: "outro" });
        await expect(acceptServiceRevision(proposalId, revisionId)).rejects.toThrow();
        expect(db.proposal.updateMany).not.toHaveBeenCalled();
    });

    it("rejeita aceite quando o orçamento mudou desde a publicação", async () => {
        db.proposalServiceRevision.findFirst.mockResolvedValueOnce(revision).mockResolvedValueOnce({ id: revisionId });
        db.proposal.updateMany.mockResolvedValue({ count: 0 });
        await expect(acceptServiceRevision(proposalId, revisionId)).rejects.toThrow();
        expect(db.proposal.update).not.toHaveBeenCalled();
    });

    it("aplica apenas totais e serviços, e repete o aceite sem gravar duas vezes", async () => {
        db.proposalServiceRevision.findFirst
            .mockResolvedValueOnce(revision)
            .mockResolvedValueOnce({ id: revisionId })
            .mockResolvedValueOnce({ ...revision, acceptedAt: updatedAt });
        db.proposal.updateMany.mockResolvedValue({ count: 1 });
        await acceptServiceRevision(proposalId, revisionId);
        await acceptServiceRevision(proposalId, revisionId);
        expect(db.proposal.updateMany).toHaveBeenCalledOnce();
        expect(db.proposal.updateMany).toHaveBeenCalledWith({
            where: { id: proposalId, approved: true, updatedAt },
            data: { totalAmount: 1200, discountAmount: 0, discountPercent: 0 },
        });
        expect(db.proposal.update).toHaveBeenCalledOnce();
        expect(db.proposalServiceRevision.update).toHaveBeenCalledOnce();
    });
});
