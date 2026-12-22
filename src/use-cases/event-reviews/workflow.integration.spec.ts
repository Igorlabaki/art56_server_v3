import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import prisma from "../../services/prisma-client";
import { saveReviewSettings } from "./store";
import { invalidateReviewSubmission, prepareReviewInvite, proposalReviewSummary, readPublicReview, submitPublicReview } from "./workflow";
import { reviewComments, venueReviewResults } from "./results";

const testDatabase = process.env.EVENTHUB_REVIEW_TEST_DATABASE_URL;

describe.skipIf(!testDatabase)("avaliação pós-evento com MySQL descartável", () => {
    it("serializa emissões e envios concorrentes, consolida resultados e remove os vínculos", async () => {
        const database = new URL(testDatabase!);
        if (testDatabase !== process.env.DATABASE_URL || database.protocol !== "mysql:" || database.hostname !== "127.0.0.1" || !database.pathname.startsWith("/eventhub_review_test")) {
            throw new Error("Use o mesmo banco local descartável em DATABASE_URL e EVENTHUB_REVIEW_TEST_DATABASE_URL.");
        }
        vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("base64"));
        vi.stubEnv("EVENT_REVIEW_PUBLIC_ORIGIN", "https://frontend.example.test");
        const actor = randomUUID();
        const organization = await prisma.organization.create({ data: { name: `review-test-${actor}` } });
        const house = {
            organizationId: organization.id, street: "Rua Teste", streetNumber: "1", neighborhood: "Centro",
            city: "Teste", state: "SP", cep: "00000-000", hasOvernightStay: false, pricingModel: "PER_DAY" as const, maxGuest: 100,
        };
        try {
            const venue = await prisma.venue.create({ data: { ...house, name: `review-space-${actor}` } });
            const other = await prisma.venue.create({ data: { ...house, name: `other-space-${actor}` } });
            const startDate = new Date("2020-10-10T12:00:00Z");
            const endDate = new Date("2020-10-10T18:00:00Z");
            const proposal = await prisma.proposal.create({ data: {
                venueId: venue.id, approved: true, completeClientName: "Cliente Teste", whatsapp: "11999990184",
                type: "EVENT", trafficSource: "OTHER", startDate, endDate, guestNumber: 12, description: "Evento fictício",
                basePrice: 1000, extraHoursQty: 0, extraHourPrice: 0, totalAmount: 1000,
                dateEvents: { create: { venueId: venue.id, title: "Reserva de teste", type: "EVENT", startDate, endDate } },
            } });
            const settings = await saveReviewSettings(venue.id, actor, { revision: 0, enabled: true, questions: [{ title: "Indicaria o espaço?", type: "binary" }] });
            const state = await proposalReviewSummary(proposal.id, { send: true, read: false, revoke: false, invalidate: false, edit: false, dates: false });
            if (!state.visible || !state.recipient || !state.periodRevision) throw new Error("Orçamento de teste inelegível");
            const payload = { recipientRevision: state.recipient.revision, periodRevision: state.periodRevision, confirmedOccurrence: true };
            const links = await Promise.all([prepareReviewInvite(proposal.id, venue.id, actor, payload), prepareReviewInvite(proposal.id, venue.id, actor, payload)]);
            expect(links[0].url).toBe(links[1].url);
            expect(links.filter((link) => link.created)).toHaveLength(1);
            const token = links[0].url.split("/").pop()!;
            const response = { token, answers: [
                { questionRevisionId: "experience-1", type: "rating" as const, value: 5 },
                { questionRevisionId: "improvements-1", type: "text" as const, value: "A sinalização" },
                { questionRevisionId: settings.questions[2].revisionId, type: "binary" as const, value: false },
            ] };
            expect((await Promise.all([submitPublicReview(response), submitPublicReview(response)])).filter(Boolean)).toHaveLength(1);
            expect(await readPublicReview(token)).toEqual({ status: "received" });
            const aggregate = await venueReviewResults(venue.id);
            expect(aggregate.validSubmissionCount).toBe(1);
            expect(aggregate.questions[0]).toMatchObject({ average: 5, responseCount: 1 });
            expect(aggregate.questions[2].distribution).toEqual([{ value: true, count: 0 }, { value: false, count: 1 }]);
            expect((await venueReviewResults(other.id)).validSubmissionCount).toBe(0);
            const comments = await reviewComments(venue.id, "improvements-1");
            expect(comments.items[0]).toMatchObject({ recipientName: "Cliente Teste", proposalId: proposal.id, value: "A sinalização" });
            await invalidateReviewSubmission(proposal.id, venue.id, comments.items[0].id, actor, "Evento incorreto");
            expect((await venueReviewResults(venue.id)).validSubmissionCount).toBe(0);
            await prisma.proposal.delete({ where: { id: proposal.id } });
            expect(await prisma.proposalReview.count({ where: { proposalId: proposal.id } })).toBe(0);
            expect(await prisma.reviewInvite.count({ where: { proposalId: proposal.id } })).toBe(0);
            await expect(readPublicReview(token)).rejects.toMatchObject({ status: 404 });
        } finally {
            await prisma.organization.delete({ where: { id: organization.id } });
            vi.unstubAllEnvs();
            await prisma.$disconnect();
        }
    }, 25_000);
});
