import type { Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    serviceArtwork: { findFirst: vi.fn() },
    service: { findMany: vi.fn() },
    proposal: { findFirst: vi.fn() },
    proposalServiceRevision: { findFirst: vi.fn() },
}));
const send = vi.hoisted(() => vi.fn());
vi.mock("../../services/prisma-client", () => ({ default: db }));
vi.mock("../../services/upload-config-sw", () => ({ s3Client: { send } }));
vi.mock("../../repositories/in-prisma/venue-in-prisma-repository", () => ({
    PrismaVenueRepository: class { async getPublicPresentation() { return { id: "venue" }; } },
}));

import { readServiceArtwork } from "./service-artwork";

const id = "41cc4833-49b1-4395-80e8-d7bb44ad20c7";
const visible = { id, mimeType: "image/webp", caption: "Entrada", isPublic: true };

function response() {
    const mock = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn(), send: vi.fn() };
    return { mock, res: mock as unknown as Response };
}

describe("leitura pública das artes", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        db.serviceArtwork.findFirst.mockResolvedValue({ id, objectKey: "private-key", mimeType: "image/webp" });
        send.mockResolvedValue({ Body: { transformToByteArray: async () => new Uint8Array([12]) } });
    });

    it("não consulta S3 para arte interna do catálogo", async () => {
        const { mock, res } = response();
        db.service.findMany.mockResolvedValue([{ gallery: [{ ...visible, isPublic: false }] }]);
        await readServiceArtwork("slug-do-espaco", id, undefined, undefined, res);
        expect(db.serviceArtwork.findFirst).toHaveBeenCalledWith({ where: { id, venueId: "venue" } });
        expect(mock.status).toHaveBeenCalledWith(404);
        expect(send).not.toHaveBeenCalled();
    });

    it("valida a revisão pelo orçamento e pelo espaço de origem", async () => {
        const { mock, res } = response();
        db.proposal.findFirst.mockResolvedValue({ id: "proposal" });
        db.proposalServiceRevision.findFirst.mockResolvedValue(null);
        await readServiceArtwork("venue", id, "abcdefgh", "outra-revisao", res);
        expect(db.proposal.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { venueId: "venue", publicCode: "abcdefgh" } }));
        expect(db.proposalServiceRevision.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: "outra-revisao", proposalId: "proposal" },
        }));
        expect(mock.status).toHaveBeenCalledWith(404);
        expect(send).not.toHaveBeenCalled();
    });

    it("serve a arte publicada da proposta mesmo sem referência ativa no catálogo", async () => {
        const { mock, res } = response();
        db.proposal.findFirst.mockResolvedValue({ id: "proposal", proposalServices: [{ gallery: [visible] }] });
        await readServiceArtwork("venue", id, "abcdefgh", undefined, res);
        expect(db.service.findMany).not.toHaveBeenCalled();
        expect(mock.send).toHaveBeenCalledWith(Buffer.from([12]));
        expect(mock.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    });

    it("não serve arte de outro espaço", async () => {
        const { mock, res } = response();
        db.serviceArtwork.findFirst.mockResolvedValue(null);
        await readServiceArtwork("outro-espaco", id, undefined, undefined, res);
        expect(db.serviceArtwork.findFirst).toHaveBeenCalledWith({ where: { id, venueId: "venue" } });
        expect(mock.status).toHaveBeenCalledWith(404);
        expect(send).not.toHaveBeenCalled();
    });

    it("serve a foto pública do catálogo vinculada ao espaço", async () => {
        const { mock, res } = response();
        db.service.findMany.mockResolvedValue([{ gallery: [visible] }]);
        await readServiceArtwork("slug-do-espaco", id, undefined, undefined, res);
        expect(mock.send).toHaveBeenCalledWith(Buffer.from([12]));
        expect(send).toHaveBeenCalled();
    });
});
