import db from "../services/prisma-client";
import { cleanupRemovedVenueDocumentation } from "../use-cases/venue-documentation/cleanup";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { s3Client } from "../services/upload-config-sw";

const retention = 24 * 60 * 60 * 1000;
const batchSize = 100;

async function deleteObject(key: string) {
    const bucket = process.env.AWS_BUCKET_NAME;
    if (!bucket) throw new Error("Armazenamento da Documentação indisponível.");
    await s3Client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

async function reconcile(apply: boolean) {
    const cutoff = new Date(Date.now() - retention);
    const [pending, missingSpaces] = await Promise.all([
        db.venueDocumentOperation.findMany({
            where: { objectKey: { not: null }, updatedAt: { lt: cutoff } },
            orderBy: { updatedAt: "asc" }, take: batchSize,
        }),
        db.$queryRaw<Array<{ venueId: string }>>`
            SELECT DISTINCT scopes.venueId FROM (
                SELECT venueId FROM venue_document_folder
                UNION SELECT venueId FROM venue_document_item
                UNION SELECT venueId FROM venue_document_asset
                UNION SELECT venueId FROM venue_document_operation
            ) AS scopes LEFT JOIN venue ON venue.id = scopes.venueId
            WHERE venue.id IS NULL LIMIT ${batchSize}
        `,
    ]);
    let orphans = 0;
    for (const operation of pending) {
        const objectKey = operation.objectKey;
        if (!objectKey) continue;
        const where = { venueId_actorId_id: { venueId: operation.venueId, actorId: operation.actorId, id: operation.id } };
        const hasAsset = await db.venueDocumentAsset.findUnique({ where: { objectKey }, select: { id: true } });
        if (hasAsset) {
            if (apply && operation.result) await db.venueDocumentOperation.update({ where, data: { objectKey: null } });
            continue;
        }
        orphans++;
        if (!apply) continue;
        const claimed = await db.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM venue WHERE id = ${operation.venueId} FOR UPDATE`;
            const latest = await tx.venueDocumentOperation.findUnique({ where });
            if (!latest || latest.objectKey !== objectKey || (!latest.cancelledAt && latest.updatedAt >= cutoff)) return false;
            if (await tx.venueDocumentAsset.findUnique({ where: { objectKey }, select: { id: true } })) return false;
            await tx.venueDocumentOperation.update({ where, data: { cancelledAt: latest.result ? null : new Date() } });
            return true;
        });
        if (!claimed) continue;
        await deleteObject(objectKey);
        await db.venueDocumentOperation.update({ where, data: { objectKey: null } });
    }
    for (const { venueId } of missingSpaces) {
        if (!apply) continue;
        if (!venueId || await db.venue.findUnique({ where: { id: venueId }, select: { id: true } })) continue;
        const operations = await db.venueDocumentOperation.findMany({
            where: { venueId, objectKey: { not: null } }, select: { updatedAt: true },
        });
        if (operations.some(({ updatedAt }) => updatedAt >= cutoff)) continue;
        await cleanupRemovedVenueDocumentation(venueId);
    }
    console.log(`Documentação: ${orphans} objeto(s) em revisão e ${missingSpaces.length} espaço(s) removido(s).`);
}

void reconcile(process.argv.includes("--apply")).catch(() => {
    console.error("Falha ao reconciliar a Documentação. Execute novamente para retomar.");
    process.exitCode = 1;
}).finally(() => db.$disconnect());
