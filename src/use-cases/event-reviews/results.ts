import type { Prisma } from "@prisma/client";
import prisma from "../../services/prisma-client";
import { reviewNotFound } from "./store";
import { fixedQuestions, readQuestions } from "./rules";

const validSubmission = (venueId: string): Prisma.ReviewSubmissionWhereInput => ({
    invalidatedAt: null, invite: { status: "ANSWERED", review: { venueId, proposal: { venueId } } },
});

export async function venueReviewResults(venueId: string) {
    const where = validSubmission(venueId);
    const groupedQuery = prisma.reviewAnswer.groupBy({
        by: ["questionRevisionId", "ratingValue", "binaryValue"], where: { submission: where },
        orderBy: { questionRevisionId: "asc" }, _count: { _all: true },
    });
    const [settings, validSubmissionCount, versions, grouped] = await prisma.$transaction([
        prisma.venueReviewSettings.findUnique({ where: { venueId } }),
        prisma.reviewSubmission.count({ where }),
        prisma.reviewTemplateVersion.findMany({ where: { venueId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, questions: true, createdAt: true } }),
        groupedQuery,
    ], { isolationLevel: "RepeatableRead" });
    const currentVersion = versions.find((version) => version.id === settings?.currentVersionId);
    const current = currentVersion ? readQuestions(currentVersion.questions) : fixedQuestions;
    const questions = new Map(current.map((question) => [question.revisionId, { question, current: true, versionDate: currentVersion?.createdAt ?? null }]));
    const groups = new Map<string, typeof grouped>();
    grouped.forEach((row) => {
        const items = groups.get(row.questionRevisionId) ?? [];
        items.push(row);
        groups.set(row.questionRevisionId, items);
    });
    for (const version of versions) {
        for (const question of readQuestions(version.questions)) {
            if (groups.has(question.revisionId) && !questions.has(question.revisionId)) {
                questions.set(question.revisionId, { question, current: false, versionDate: version.createdAt });
            }
        }
    }
    return { validSubmissionCount, questions: Array.from(questions.values(), ({ question, current, versionDate }) => {
        const values = groups.get(question.revisionId) ?? [];
        const responseCount = values.reduce((sum, item) => sum + item._count._all, 0);
        const options = question.type === "rating" ? [1, 2, 3, 4, 5] : question.type === "binary" ? [true, false] : [];
        const distribution = options.map((value) => ({ value, count: values.find((item) => (item.ratingValue ?? item.binaryValue) === value)?._count._all ?? 0 }));
        const average = question.type === "rating" && responseCount
            ? values.reduce((sum, item) => sum + (item.ratingValue ?? 0) * item._count._all, 0) / responseCount : null;
        return { questionRevisionId: question.revisionId, label: question.title, type: question.type, current, versionDate, responseCount, average, distribution };
    }) };
}

export async function reviewComments(venueId: string, questionRevisionId: string, cursor?: string) {
    if (questionRevisionId !== "improvements-1") {
        const versions = await prisma.reviewTemplateVersion.findMany({ where: { venueId }, select: { questions: true } });
        if (!versions.some((version) => readQuestions(version.questions).some(({ revisionId, type }) => revisionId === questionRevisionId && type === "text"))) throw reviewNotFound();
    }
    const where = validSubmission(venueId);
    const answerWhere = { questionRevisionId, textValue: { not: null }, submission: where };
    const anchor = cursor ? await prisma.reviewAnswer.findFirst({ where: {
        questionRevisionId, submissionId: cursor, textValue: { not: null },
        submission: { invite: { review: { venueId, proposal: { venueId } } } },
    }, select: { submission: { select: { submittedAt: true } } } }) : null;
    if (cursor && !anchor) throw reviewNotFound();
    const cutoff = anchor?.submission.submittedAt;
    const rows = await prisma.reviewAnswer.findMany({
        where: { ...answerWhere, ...(cutoff ? { OR: [{ submission: { submittedAt: { lt: cutoff } } }, { submissionId: { lt: cursor }, submission: { submittedAt: cutoff } }] } : {}) },
        orderBy: [{ submission: { submittedAt: "desc" } }, { submissionId: "desc" }], take: 21,
        select: { submissionId: true, textValue: true, submission: { select: { submittedAt: true, invite: { select: {
            proposalId: true, recipientName: true, eventLabel: true, startDay: true, endDay: true,
        } } } } },
    });
    const page = rows.slice(0, 20);
    return {
        items: page.map(({ submissionId, textValue, submission }) => ({ id: submissionId, value: textValue, submittedAt: submission.submittedAt, ...submission.invite })),
        nextCursor: rows.length > page.length ? page[19].submissionId : null,
    };
}
