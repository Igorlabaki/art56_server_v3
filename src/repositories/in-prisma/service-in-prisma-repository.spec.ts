import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { PrismaServiceRepository } from "./service-in-prisma-repository";

const artworkId = "18075b20-55f1-4b66-bbf4-4132150971bd";
const gallery = [{ id: artworkId, mimeType: "image/webp" as const, caption: "Entrada", isPublic: true }];

describe("vínculo de galeria do serviço", () => {
    const prisma = {
        serviceArtwork: { findMany: vi.fn(), updateMany: vi.fn() },
        $transaction: vi.fn(),
    };
    const repository = new PrismaServiceRepository(prisma as never);

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("aceita arte do mesmo espaço e recusa referência cruzada", async () => {
        prisma.serviceArtwork.findMany.mockResolvedValueOnce([{ id: artworkId, mimeType: "image/webp" }]);
        await expect(repository.validateGallery("venue-a", gallery)).resolves.toEqual(expect.objectContaining({ venueId: "venue-a" }));
        expect(prisma.serviceArtwork.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "venue-a", id: { in: [artworkId] } }),
        }));

        prisma.serviceArtwork.findMany.mockResolvedValueOnce([]);
        await expect(repository.validateGallery("venue-b", gallery)).rejects.toBeInstanceOf(HttpBadRequestError);
    });
});
