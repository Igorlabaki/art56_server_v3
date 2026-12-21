import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import prisma from "../../services/prisma-client";
import { s3Client } from "../../services/upload-config-sw";

async function deleteObject(key: string) {
    const bucket = process.env.AWS_BUCKET_NAME;
    if (!bucket) throw new Error("Armazenamento da Documentação indisponível.");
    await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function cleanupRemovedVenueDocumentation(venueId: string) {
    if (!venueId || await prisma.venue.findUnique({ where: { id: venueId }, select: { id: true } })) return false;
    const [assets, operations] = await Promise.all([
        prisma.venueDocumentAsset.findMany({ where: { venueId, objectKey: { not: null } }, select: { objectKey: true } }),
        prisma.venueDocumentOperation.findMany({
            where: { venueId, objectKey: { not: null } }, select: { objectKey: true },
        }),
    ]);
    const keys = [...new Set([...assets, ...operations].flatMap(({ objectKey }) => objectKey ? [objectKey] : []))];
    for (const key of keys) await deleteObject(key);
    await prisma.$transaction(async (tx) => {
        await tx.venueDocumentFolder.deleteMany({ where: { venueId } });
        await tx.venueDocumentItem.deleteMany({ where: { venueId } });
        await tx.venueDocumentAsset.deleteMany({ where: { venueId } });
        await tx.venueDocumentOperation.deleteMany({ where: { venueId } });
    });
    return true;
}

export async function cleanupRemovedVenuesDocumentation(venueIds: readonly string[]) {
    for (const venueId of venueIds) {
        try {
            await cleanupRemovedVenueDocumentation(venueId);
        } catch (error) {
            console.error("Documentação: limpeza pendente após exclusão do espaço", error instanceof Error ? error.name : "UnknownError");
        }
    }
}
