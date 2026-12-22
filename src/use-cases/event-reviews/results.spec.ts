import { expect, it, vi } from "vitest";
import { fixedQuestions } from "./rules";

const db = vi.hoisted(() => ({
    $transaction: vi.fn(), venueReviewSettings: { findUnique: vi.fn() }, reviewSubmission: { count: vi.fn() },
    reviewTemplateVersion: { findMany: vi.fn() }, reviewAnswer: { groupBy: vi.fn() },
}));
vi.mock("../../services/prisma-client", () => ({ default: db }));

import { venueReviewResults } from "./results";

it("agrega por revisão e por espaço, mantendo zeros e contando Não como resposta", async () => {
    const binary = { id: "setup", revisionId: "setup-binary", title: "Montagem conforme o combinado?", type: "binary", required: false };
    const previous = { ...binary, revisionId: "setup-rating", title: "Como avalia a montagem?", type: "rating" };
    const date = new Date("2026-11-01T09:30:00Z");
    db.$transaction.mockImplementation((operations: Promise<unknown>[]) => Promise.all(operations));
    db.venueReviewSettings.findUnique.mockResolvedValue({ currentVersionId: "current-model" });
    db.reviewSubmission.count.mockResolvedValue(24);
    db.reviewTemplateVersion.findMany.mockResolvedValue([
        { id: "old-model", createdAt: date, questions: [...fixedQuestions, previous] },
        { id: "current-model", createdAt: date, questions: [...fixedQuestions, binary] },
    ]);
    const row = (questionRevisionId: string, count: number, ratingValue: number | null = null, binaryValue: boolean | null = null) => ({
        questionRevisionId, ratingValue, binaryValue, _count: { _all: count },
    });
    db.reviewAnswer.groupBy.mockResolvedValue([
        row("experience-1", 1, 3), row("experience-1", 5, 4), row("experience-1", 18, 5),
        row("improvements-1", 9), row("setup-binary", 14, null, true), row("setup-binary", 3, null, false), row("setup-rating", 1, 4),
    ]);
    const result = await venueReviewResults("space-a");
    expect(result.validSubmissionCount).toBe(24);
    expect(result.questions[0]).toMatchObject({ average: 113 / 24, responseCount: 24 });
    expect(result.questions[0].distribution.map(({ count }) => count)).toEqual([0, 0, 1, 5, 18]);
    expect(result.questions[1]).toMatchObject({ average: null, responseCount: 9 });
    expect(result.questions[2]).toMatchObject({ average: null, responseCount: 17, distribution: [{ value: true, count: 14 }, { value: false, count: 3 }] });
    expect(result.questions[3]).toMatchObject({ questionRevisionId: "setup-rating", current: false, average: 4 });
    expect(db.reviewSubmission.count).toHaveBeenCalledWith({ where: { invalidatedAt: null, invite: { status: "ANSWERED", review: { venueId: "space-a", proposal: { venueId: "space-a" } } } } });
});
