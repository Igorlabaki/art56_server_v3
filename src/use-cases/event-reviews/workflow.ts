import { randomBytes } from "node:crypto";
import type { Prisma, ReviewInvite } from "@prisma/client";
import type { z } from "zod";
import prisma from "../../services/prisma-client";
import { EncryptionService } from "../../services/encryption-service";
import { getReviewSettings, lockReviewProposal, lockReviewVenue, reviewAudit, reviewNotFound, reviewPilotAllows, reviewTransaction } from "./store";
import { digest, inviteInput, normalizeReviewPhone, readQuestions, ReviewError, reviewPeriod, submissionInput, validateAnswers } from "./rules";

const inviteLifetime = 30 * 86_400_000;
const eventLabels = { EVENT: "Evento", PRODUCTION: "Produção", BARTER: "Permuta", OVERNIGHT: "Estadia", OTHER: "Evento" };
const categoryLabels = { CORPORATE: "Evento corporativo", BIRTHDAY: "Aniversário", BACHELOR_PARTY: "Despedida de solteiro", WEDDING: "Casamento", COFFEE_BREAK: "Coffee break", OTHER: "Evento" };

async function context(proposalId: string, db: Prisma.TransactionClient, now: Date) {
    const proposal = await db.proposal.findUnique({ where: { id: proposalId }, select: {
        id: true, venueId: true, approved: true, whatsapp: true, completeClientName: true, type: true, eventCategory: true,
        venue: { select: { name: true } },
        dateEvents: { select: { id: true, type: true, startDate: true, endDate: true } },
    } });
    if (!proposal) throw reviewNotFound();
    const phone = normalizeReviewPhone(proposal.whatsapp);
    const recipientRevision = digest(JSON.stringify([phone ?? proposal.whatsapp.trim(), proposal.completeClientName.trim().toLocaleLowerCase("pt-BR")]));
    const period = reviewPeriod(proposal.approved, proposal.dateEvents, now);
    const eventLabel = proposal.eventCategory && proposal.type === "EVENT"
        ? categoryLabels[proposal.eventCategory] : eventLabels[proposal.type as keyof typeof eventLabels] ?? "Evento";
    return { ...proposal, phone, recipientRevision, period, eventLabel };
}

type ReviewContext = Awaited<ReturnType<typeof context>>;
const compatible = (invite: ReviewInvite, current: ReviewContext) =>
    invite.periodRevision === current.period.revision && invite.recipientRevision === current.recipientRevision;

async function revokePending(db: Prisma.TransactionClient, invite: ReviewInvite, venueId: string, reason: string, actorId?: string) {
    if (invite.status !== "PREPARED") return;
    await db.reviewInvite.update({ where: { id: invite.id }, data: {
        status: "REVOKED", revokedReason: reason, revokedAt: new Date(), tokenCiphertext: null,
    } });
    await db.proposalReview.updateMany({ where: { proposalId: invite.proposalId, activeInviteId: invite.id }, data: { activeInviteId: null } });
    await reviewAudit(db, { venueId, proposalId: invite.proposalId, actorId, action: "INVITE_REVOKED", resourceId: invite.id, detail: reason });
}

/** Called inside the same write transaction as agenda or recipient changes. */
export async function reconcilePendingReview(db: Prisma.TransactionClient, proposalId: string, reason: string) {
    const review = await db.proposalReview.findUnique({ where: { proposalId }, select: { activeInviteId: true } });
    if (!review?.activeInviteId) return;
    const invite = await db.reviewInvite.findUnique({ where: { id: review.activeInviteId } });
    if (!invite) return;
    const current = await context(proposalId, db, new Date());
    if (!compatible(invite, current)) await revokePending(db, invite, current.venueId, reason);
}

export async function proposalReviewSummary(proposalId: string, capabilities: { send: boolean; read: boolean; revoke: boolean; invalidate: boolean; edit: boolean; dates: boolean }) {
    const now = new Date();
    const current = await context(proposalId, prisma, now);
    const [settings, review, newest] = await Promise.all([
        prisma.venueReviewSettings.findUnique({ where: { venueId: current.venueId }, select: { enabled: true } }),
        prisma.proposalReview.findUnique({ where: { proposalId } }),
        prisma.reviewInvite.findFirst({ where: { proposalId, review: { venueId: current.venueId } }, orderBy: [{ preparedAt: "desc" }, { id: "desc" }], include: { submission: true } }),
    ]);
    if (review && review.venueId !== current.venueId) return { visible: false as const };
    const latest = review?.activeInviteId && review.activeInviteId !== newest?.id
        ? await prisma.reviewInvite.findFirst({ where: { id: review.activeInviteId, proposalId }, include: { submission: true } }) ?? newest
        : newest;
    const enabled = Boolean(settings?.enabled && reviewPilotAllows(current.venueId));
    if (!enabled && !latest) return { visible: false as const };
    const validSubmission = review?.validSubmissionId ? await prisma.reviewSubmission.findUnique({ where: { id: review.validSubmissionId }, include: {
        answers: { where: { questionRevisionId: "experience-1" }, select: { ratingValue: true } },
    } }) : null;
    let status = current.period.reason ? "UNAVAILABLE" : "AVAILABLE";
    if (latest?.status === "PREPARED") status = !compatible(latest, current) || current.period.reason
        ? "INVALID_LINK" : latest.expiresAt <= now ? "EXPIRED" : "PREPARED";
    if (latest?.status === "REVOKED") status = latest.submission?.invalidatedAt ? "INVALID_RESPONSE" : "INVALID_LINK";
    if (validSubmission) status = "ANSWERED";
    const preparedBy = latest && status === "PREPARED" ? await prisma.user.findUnique({
        where: { id: latest.preparedBy }, select: { username: true },
    }) : null;
    return {
        visible: true as const, status, eligibilityReason: current.period.reason,
        availableOn: current.period.availableOn,
        recipient: capabilities.send ? { name: current.completeClientName, phone: current.phone, revision: current.recipientRevision } : undefined,
        event: { label: current.eventLabel, spaceName: current.venue.name, startDay: current.period.startDay, endDay: current.period.endDay },
        periodRevision: capabilities.send ? current.period.revision : undefined,
        requiresOccurrenceConfirmation: !latest || latest.periodRevision !== current.period.revision,
        invite: latest ? { id: latest.id, preparedAt: latest.preparedAt, expiresAt: latest.expiresAt, preparedBy: preparedBy?.username ?? null } : null,
        submission: validSubmission ? { receivedAt: validSubmission.submittedAt, rating: validSubmission.answers[0]?.ratingValue ?? null } : null,
        history: capabilities.read ? await prisma.reviewSubmission.findMany({
            where: { invite: { proposalId } }, orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
            select: { id: true, submittedAt: true, invalidatedAt: true },
        }) : undefined,
        canSend: capabilities.send && !validSubmission && !current.period.reason && (enabled || status === "PREPARED"),
        canRevoke: capabilities.revoke && !validSubmission && status === "PREPARED",
        canInvalidate: capabilities.invalidate,
        canEditContact: capabilities.edit,
        canEditDates: capabilities.dates,
    };
}

function publicOrigin() {
    const configured = process.env.EVENT_REVIEW_PUBLIC_ORIGIN || process.env.FRONTEND_URL;
    const value = configured || (process.env.NODE_ENV === "production" ? null : "http://localhost:8080");
    const origin = value ? new URL(value) : null;
    if (!origin || (origin.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname)))) {
        throw new ReviewError(503, "PUBLIC_ORIGIN_UNAVAILABLE", "O endereço público da avaliação ainda não foi configurado.");
    }
    return origin.origin;
}

export async function prepareReviewInvite(proposalId: string, venueId: string, actorId: string, input: z.infer<typeof inviteInput>) {
    const origin = publicOrigin();
    return reviewTransaction(async (db) => {
        await lockReviewVenue(db, venueId);
        await lockReviewProposal(db, proposalId);
        const now = new Date();
        const current = await context(proposalId, db, now);
        if (current.venueId !== venueId) throw reviewNotFound();
        if (current.recipientRevision !== input.recipientRevision) throw new ReviewError(409, "RECIPIENT_CHANGED", "O contato mudou. Confira o destinatário antes de continuar.");
        if (current.period.revision !== input.periodRevision) throw new ReviewError(409, "PERIOD_CHANGED", "A agenda mudou. Confira a data antes de continuar.");
        if (!current.phone) throw new ReviewError(422, "INVALID_RECIPIENT", "Revise o WhatsApp do cliente.");
        if (current.period.reason) throw new ReviewError(409, "NOT_ELIGIBLE", "O orçamento ainda não está disponível para avaliação.");
        const review = await db.proposalReview.findUnique({ where: { proposalId } });
        if (review && review.venueId !== venueId) throw reviewNotFound();
        if (review?.validSubmissionId) throw new ReviewError(409, "ALREADY_RESPONDED", "A avaliação já foi respondida.");
        const activeInvite = review?.activeInviteId
            ? await db.reviewInvite.findFirst({ where: { id: review.activeInviteId, proposalId } })
            : null;
        const latest = activeInvite ?? await db.reviewInvite.findFirst({ where: { proposalId }, orderBy: [{ preparedAt: "desc" }, { id: "desc" }] });
        const sameContext = latest && compatible(latest, current);
        const encryption = new EncryptionService();
        const payload = (invite: ReviewInvite, token: string, created: boolean) => ({
            created, inviteId: invite.id, url: `${origin}/avaliacao/${token}`, preparedAt: invite.preparedAt,
            expiresAt: invite.expiresAt, recipient: { name: current.completeClientName, phone: current.phone },
        });
        if (latest?.status === "PREPARED" && sameContext && latest.expiresAt > now && latest.tokenCiphertext) {
            return payload(latest, encryption.decrypt(latest.tokenCiphertext), false);
        }
        const settings = await getReviewSettings(venueId, db);
        if (!settings.enabled || !settings.versionId || !reviewPilotAllows(venueId)) throw new ReviewError(409, "REVIEW_DISABLED", "A avaliação está desativada neste espaço.");
        if (!input.confirmedOccurrence && (!latest || latest.periodRevision !== current.period.revision)) {
            throw new ReviewError(422, "OCCURRENCE_REQUIRED", "Confirme que este evento aconteceu.");
        }
        const renewed = latest?.status === "PREPARED" && sameContext && latest.expiresAt <= now;
        if (latest?.status === "PREPARED") await revokePending(db, latest, venueId, renewed ? "RENEWED" : "CONTEXT_CHANGED", actorId);
        if (!review) await db.proposalReview.create({ data: { proposalId, venueId } });
        const token = randomBytes(32).toString("base64url");
        const invite = await db.reviewInvite.create({ data: {
            proposalId, versionId: renewed ? latest.versionId : settings.versionId,
            tokenDigest: digest(token), tokenCiphertext: encryption.encrypt(token),
            periodRevision: current.period.revision, recipientRevision: current.recipientRevision,
            startDay: current.period.startDay, endDay: current.period.endDay,
            recipientName: current.completeClientName, spaceName: current.venue.name, eventLabel: current.eventLabel,
            preparedBy: actorId, preparedAt: now, expiresAt: new Date(+now + inviteLifetime),
        } });
        await db.proposalReview.update({ where: { proposalId }, data: { activeInviteId: invite.id } });
        await reviewAudit(db, { venueId, proposalId, actorId, action: renewed ? "INVITE_RENEWED" : "INVITE_PREPARED", resourceId: invite.id, detail: invite.versionId });
        return payload(invite, token, true);
    });
}

export async function revokeReviewInvite(proposalId: string, venueId: string, inviteId: string, actorId: string) {
    return reviewTransaction(async (db) => {
        await lockReviewProposal(db, proposalId);
        const invite = await db.reviewInvite.findFirst({ where: { id: inviteId, proposalId, review: { venueId } } });
        if (!invite) throw reviewNotFound();
        if (invite.status === "ANSWERED") throw new ReviewError(409, "ALREADY_RESPONDED", "A avaliação já foi respondida.");
        await revokePending(db, invite, venueId, "MANUAL", actorId);
        return { status: "revoked" };
    });
}

async function resolvePublicInvite(db: Prisma.TransactionClient, token: string, now: Date) {
    const invite = await db.reviewInvite.findUnique({ where: { tokenDigest: digest(token) }, include: { version: true, review: true } });
    if (!invite || invite.expiresAt <= now || invite.status === "REVOKED") throw reviewNotFound();
    if (invite.status === "ANSWERED") return invite;
    const current = await context(invite.proposalId, db, now);
    if (invite.review.venueId !== current.venueId || !compatible(invite, current) || current.period.reason || invite.review.activeInviteId !== invite.id || invite.review.validSubmissionId) throw reviewNotFound();
    return invite;
}

export async function readPublicReview(token: string) {
    const invite = await resolvePublicInvite(prisma, token, new Date());
    if (invite.status === "ANSWERED") return { status: "received" as const };
    return {
        status: "ready" as const, spaceName: invite.spaceName, eventLabel: invite.eventLabel,
        startDay: invite.startDay, endDay: invite.endDay,
        questions: readQuestions(invite.version.questions).map(({ revisionId, title, type, required }) => ({ revisionId, title, type, required })),
    };
}

export async function submitPublicReview(input: z.infer<typeof submissionInput>) {
    return reviewTransaction(async (db) => {
        const reference = await db.reviewInvite.findUnique({ where: { tokenDigest: digest(input.token) }, select: { proposalId: true } });
        if (!reference) throw reviewNotFound();
        await lockReviewProposal(db, reference.proposalId);
        const invite = await resolvePublicInvite(db, input.token, new Date());
        if (invite.status === "ANSWERED") return false;
        const answers = validateAnswers(readQuestions(invite.version.questions), input.answers);
        const submission = await db.reviewSubmission.create({ data: { inviteId: invite.id, answers: { create: answers } } });
        await db.reviewInvite.update({ where: { id: invite.id }, data: { status: "ANSWERED", tokenCiphertext: null } });
        await db.proposalReview.update({ where: { proposalId: invite.proposalId }, data: { activeInviteId: null, validSubmissionId: submission.id } });
        await reviewAudit(db, { venueId: invite.review.venueId, proposalId: invite.proposalId, action: "RESPONSE_RECEIVED", resourceId: submission.id });
        return true;
    });
}

export async function reviewSubmissionDetail(proposalId: string, venueId: string, submissionId: string) {
    const submission = await prisma.reviewSubmission.findFirst({ where: { id: submissionId, invite: { proposalId, review: { venueId } } }, include: { answers: true, invite: { include: { version: true } } } });
    if (!submission) throw reviewNotFound();
    return {
        id: submission.id, submittedAt: submission.submittedAt, invalidatedAt: submission.invalidatedAt, invalidationReason: submission.invalidationReason,
        event: { label: submission.invite.eventLabel, startDay: submission.invite.startDay, endDay: submission.invite.endDay, clientName: submission.invite.recipientName },
        answers: readQuestions(submission.invite.version.questions).map((question) => {
            const answer = submission.answers.find((row) => row.questionRevisionId === question.revisionId);
            return { ...question, value: answer?.ratingValue ?? answer?.binaryValue ?? answer?.textValue ?? null };
        }),
    };
}

export async function invalidateReviewSubmission(proposalId: string, venueId: string, submissionId: string, actorId: string, reason: string) {
    return reviewTransaction(async (db) => {
        await lockReviewProposal(db, proposalId);
        const submission = await db.reviewSubmission.findFirst({ where: { id: submissionId, invite: { proposalId, review: { venueId } } }, include: { invite: true } });
        if (!submission) throw reviewNotFound();
        if (submission.invalidatedAt) return { status: "invalidated" };
        const updated = await db.proposalReview.updateMany({ where: { proposalId, validSubmissionId: submission.id }, data: { validSubmissionId: null } });
        if (!updated.count) throw new ReviewError(409, "RESPONSE_CHANGED", "Atualize o histórico antes de continuar.");
        const now = new Date();
        await db.reviewSubmission.update({ where: { id: submission.id }, data: { invalidatedAt: now, invalidatedBy: actorId, invalidationReason: reason } });
        await db.reviewInvite.update({ where: { id: submission.inviteId }, data: { status: "REVOKED", revokedAt: now, revokedReason: "RESPONSE_INVALIDATED" } });
        await reviewAudit(db, { venueId, proposalId, actorId, action: "RESPONSE_INVALIDATED", resourceId: submission.id });
        return { status: "invalidated" };
    });
}
