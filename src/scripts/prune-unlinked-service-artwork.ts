import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import prisma from "../services/prisma-client";
import { s3Client } from "../services/upload-config-sw";

async function main() {
    const days = Number(process.argv.find((argument) => argument.startsWith("--days="))?.slice(7) ?? 7);
    if (!Number.isSafeInteger(days) || days < 1 || days > 3650) throw new Error("Informe --days como inteiro entre 1 e 3650.");
    const apply = process.argv.includes("--apply");
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const bucket = process.env.AWS_BUCKET_NAME;
    if (apply && !bucket) throw new Error("Armazenamento de artes indisponível.");
    const candidates = await prisma.serviceArtwork.findMany({
        where: { linkedAt: null, createdAt: { lt: cutoff } },
        orderBy: { createdAt: "asc" },
        take: 100,
        select: { id: true, objectKey: true },
    });
    console.log(`${candidates.length} arte(s) sem vínculo no lote.`);
    if (!apply) return;
    let failed = 0;
    for (const candidate of candidates) {
        const claim = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM service_artwork WHERE id = ${candidate.id} FOR UPDATE`;
            const assets = await tx.venueDocumentAsset.findMany({
                where: { kind: "SERVICE_ARTWORK", sourceId: candidate.id }, select: { id: true },
            });
            if (assets.length && await tx.venueDocumentItem.findFirst({
                where: { assetId: { in: assets.map(({ id }) => id) }, OR: [{ activeSlot: 1 }, { trashId: { not: null } }] },
                select: { id: true },
            })) return false;
            const updated = await tx.serviceArtwork.updateMany({
                where: { id: candidate.id, linkedAt: null },
                data: { deletingAt: new Date() },
            });
            return updated.count > 0;
        });
        if (!claim) continue;
        try {
            await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: candidate.objectKey }));
            await prisma.serviceArtwork.deleteMany({ where: { id: candidate.id, linkedAt: null } });
        } catch {
            failed += 1;
        }
    }
    if (failed) throw new Error(`Falha em ${failed} arte(s). Repita o lote para tentar novamente.`);
}

main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
