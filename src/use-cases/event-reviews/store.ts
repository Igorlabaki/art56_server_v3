import { Prisma } from "@prisma/client";
import prisma from "../../services/prisma-client";
import { buildQuestions, fixedQuestions, readQuestions, ReviewError, settingsInput } from "./rules";
import type { z } from "zod";

export const reviewNotFound = () => new ReviewError(404, "REVIEW_UNAVAILABLE", "Esta avaliação está indisponível.");

export function reviewPilotAllows(venueId: string) {
    const ids = (process.env.EVENT_REVIEW_PILOT_VENUE_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    return ids.length === 0 || ids.includes(venueId);
}

export async function reviewTransaction<T>(write: (db: Prisma.TransactionClient) => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await prisma.$transaction(write, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        } catch (error) {
            if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034" || attempt >= 2) throw error;
        }
    }
}

export async function lockReviewVenue(db: Prisma.TransactionClient, venueId: string) {
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM venue WHERE id = ${venueId} FOR UPDATE`;
    if (!rows.length) throw reviewNotFound();
}

export async function lockReviewProposal(db: Prisma.TransactionClient, proposalId: string) {
    const rows = await db.$queryRaw<{ id: string }[]>`SELECT id FROM proposal WHERE id = ${proposalId} FOR UPDATE`;
    if (!rows.length) throw reviewNotFound();
}

export async function reviewAudit(db: Prisma.TransactionClient, data: Prisma.EventReviewAuditUncheckedCreateInput) {
    await db.eventReviewAudit.create({ data });
}

export async function getReviewSettings(venueId: string, db: Prisma.TransactionClient = prisma) {
    const settings = await db.venueReviewSettings.findUnique({ where: { venueId } });
    const versionId = settings?.currentVersionId ?? null;
    const version = versionId ? await db.reviewTemplateVersion.findFirst({ where: { id: versionId, venueId } }) : null;
    return {
        enabled: settings?.enabled ?? false,
        revision: settings?.revision ?? 0,
        versionId,
        questions: version ? readQuestions(version.questions) : fixedQuestions,
    };
}

export async function saveReviewSettings(venueId: string, actorId: string, input: z.infer<typeof settingsInput>) {
    if (input.enabled && !reviewPilotAllows(venueId)) throw new ReviewError(403, "REVIEW_PILOT_RESTRICTED", "Este espaço ainda não participa do piloto de avaliações.");
    return reviewTransaction(async (db) => {
        await lockReviewVenue(db, venueId);
        const previous = await getReviewSettings(venueId, db);
        if (previous.revision !== input.revision) throw new ReviewError(409, "SETTINGS_CHANGED", "Outra pessoa atualizou o questionário. Recarregue a versão salva.");
        const questions = buildQuestions(previous.questions, input.questions);
        const changed = JSON.stringify(readQuestions(questions)) !== JSON.stringify(readQuestions(previous.questions));
        if (previous.enabled === input.enabled && !changed) return previous;
        const versionId = changed || !previous.versionId
            ? (await db.reviewTemplateVersion.create({ data: { venueId, questions } })).id
            : previous.versionId;
        const data = { enabled: input.enabled, currentVersionId: versionId, revision: previous.revision + 1, updatedBy: actorId };
        await db.venueReviewSettings.upsert({ where: { venueId }, create: { ...data, venueId }, update: data });
        await reviewAudit(db, {
            venueId, actorId, action: "SETTINGS_SAVED", resourceId: versionId,
            detail: JSON.stringify({ previousVersionId: previous.versionId, enabled: input.enabled }),
        });
        return { enabled: data.enabled, revision: data.revision, versionId, questions };
    });
}
