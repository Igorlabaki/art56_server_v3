import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixedQuestions } from "./rules";

const db = vi.hoisted(() => ({
    $queryRaw: vi.fn(), $transaction: vi.fn(),
    proposal: { findUnique: vi.fn() }, venueReviewSettings: { findUnique: vi.fn() },
    reviewTemplateVersion: { findFirst: vi.fn() },
    proposalReview: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    reviewInvite: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    reviewSubmission: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    eventReviewAudit: { create: vi.fn() },
}));
vi.mock("../../services/prisma-client", () => ({ default: db }));
vi.mock("../../services/encryption-service", () => ({ EncryptionService: class { encrypt(value: string) { return value; } decrypt(value: string) { return value; } } }));

import { invalidateReviewSubmission, prepareReviewInvite, proposalReviewSummary, readPublicReview, reconcilePendingReview, submitPublicReview } from "./workflow";

describe("fluxo de convite e resposta", () => {
    const venueId = "venue-review";
    const proposalId = "proposal-review";
    const actor = "operator";
    const draft = { venueId, id: proposalId, approved: true, type: "EVENT", venue: { name: "Espaço Teste" }, completeClientName: "Cliente Teste", whatsapp: "(11) 99999-0184",
        dateEvents: [{ id: "date", type: "EVENT", startDate: new Date("2020-06-01T10:00:00Z"), endDate: new Date("2020-06-01T12:00:00Z") }] };
    const anchor = { proposalId, venueId, activeInviteId: null as string | null, validSubmissionId: null as string | null };
    let invite: Record<string, any> | undefined;
    const prepareContext = async () => {
        const summary = await proposalReviewSummary(proposalId, { send: true, read: false, invalidate: false, revoke: false, edit: false, dates: false });
        if (!summary.visible) throw new Error("Review hidden in test");
        return { recipientRevision: summary.recipient!.revision, periodRevision: summary.periodRevision!, confirmedOccurrence: true };
    };

    beforeEach(() => {
        vi.resetAllMocks();
        invite = undefined;
        Object.assign(anchor, { activeInviteId: null, validSubmissionId: null });
        db.$transaction.mockImplementation((run) => run(db));
        db.$queryRaw.mockResolvedValue([{ id: proposalId }]);
        db.proposal.findUnique.mockResolvedValue(draft);
        db.venueReviewSettings.findUnique.mockResolvedValue({ enabled: true, currentVersionId: "version", revision: 1 });
        db.reviewTemplateVersion.findFirst.mockResolvedValue({ id: "version", questions: fixedQuestions });
        db.proposalReview.findUnique.mockImplementation(async () => anchor.activeInviteId || anchor.validSubmissionId ? anchor : null);
        db.proposalReview.update.mockImplementation(async ({ data }) => Object.assign(anchor, data));
        db.proposalReview.updateMany.mockImplementation(async ({ where, data }) => {
            if (where.validSubmissionId && anchor.validSubmissionId !== where.validSubmissionId) return { count: 0 };
            Object.assign(anchor, data);
            return { count: 1 };
        });
        db.reviewInvite.findFirst.mockImplementation(async () => invite);
        db.reviewInvite.findUnique.mockImplementation(async ({ where }) =>
            invite && (where.id === invite.id || where.tokenDigest === invite.tokenDigest) ? { ...invite, version: { questions: fixedQuestions }, review: anchor } : null);
        db.reviewInvite.create.mockImplementation(async ({ data }) => (invite = { ...data, id: "invite", status: "PREPARED" }));
        db.reviewInvite.update.mockImplementation(async ({ data }) => Object.assign(invite!, data));
        db.reviewSubmission.create.mockResolvedValue({ id: "submission" });
        db.reviewSubmission.findFirst.mockImplementation(async () => ({ id: "submission", inviteId: "invite", invite }));
    });

    it("exige confirmação, preserva link durante desativação e registra a resposta uma vez", async () => {
        const input = await prepareContext();
        await expect(prepareReviewInvite(proposalId, venueId, actor, { ...input, confirmedOccurrence: false })).rejects.toMatchObject({ code: "OCCURRENCE_REQUIRED" });
        const created = await prepareReviewInvite(proposalId, venueId, actor, input);
        db.venueReviewSettings.findUnique.mockResolvedValue({ enabled: false, currentVersionId: "version", revision: 2 });
        const reopened = await prepareReviewInvite(proposalId, venueId, actor, { ...input, confirmedOccurrence: false });
        expect(reopened).toMatchObject({ created: false, url: created.url });
        const token = created.url.split("/").pop()!;
        expect(await readPublicReview(token)).toMatchObject({ status: "ready", spaceName: "Espaço Teste" });
        const response = { token, answers: [{ questionRevisionId: "experience-1", type: "rating" as const, value: 5 }] };
        expect(await submitPublicReview(response)).toBe(true);
        expect(await submitPublicReview(response)).toBe(false);
        expect(db.reviewSubmission.create).toHaveBeenCalledTimes(1);
        expect(await readPublicReview(token)).toEqual({ status: "received" });
        await invalidateReviewSubmission(proposalId, venueId, "submission", actor, "Evento incorreto");
        expect(anchor.validSubmissionId).toBeNull();
        await expect(readPublicReview(token)).rejects.toMatchObject({ status: 404 });
    });

    it("revoga de forma permanente quando o telefone muda e depois volta", async () => {
        const created = await prepareReviewInvite(proposalId, venueId, actor, await prepareContext());
        const token = created.url.split("/").pop()!;
        db.proposal.findUnique.mockResolvedValue({ ...draft, whatsapp: "(11) 99999-0185" });
        await reconcilePendingReview(db as never, proposalId, "RECIPIENT_CHANGED");
        db.proposal.findUnique.mockResolvedValue(draft);
        expect(anchor.activeInviteId).toBeNull();
        expect(invite?.tokenCiphertext).toBeNull();
        await expect(readPublicReview(token)).rejects.toMatchObject({ code: "REVIEW_UNAVAILABLE" });
    });

    it("renova um link vencido com a mesma versão enquanto o contexto é o mesmo", async () => {
        const input = await prepareContext();
        const original = await prepareReviewInvite(proposalId, venueId, actor, input);
        invite!.expiresAt = new Date(0);
        db.venueReviewSettings.findUnique.mockResolvedValue({ enabled: true, currentVersionId: "new-model", revision: 2 });
        await expect(readPublicReview(original.url.split("/").pop()!)).rejects.toMatchObject({ status: 404 });
        const renewed = await prepareReviewInvite(proposalId, venueId, actor, { ...input, confirmedOccurrence: false });
        expect(renewed.url).not.toBe(original.url);
        expect(db.reviewInvite.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ versionId: "version" }) });
    });
});
