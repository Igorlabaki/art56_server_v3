import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { civilDayNumber, localDateParts } from "../../functions/local-date";
import { closingDateTypes } from "../partners/reconcile";
import type { DateEventType } from "@prisma/client";

export const questionType = z.enum(["rating", "binary", "text"]);
const identifier = z.string().min(1).max(191);
export const editableQuestion = z.object({
    id: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(160),
    type: questionType,
}).strict();
const storedQuestion = editableQuestion.extend({ id: identifier, revisionId: identifier, required: z.boolean() });
export type Question = z.infer<typeof storedQuestion>;
export const readQuestions = (value: unknown) => z.array(storedQuestion).min(2).max(4).parse(value);
export const settingsInput = z.object({
    revision: z.number().int().nonnegative(), enabled: z.boolean(), questions: z.array(editableQuestion).max(2),
}).strict();
export const inviteInput = z.object({
    recipientRevision: z.string().length(64), periodRevision: z.string().length(64), confirmedOccurrence: z.boolean(),
}).strict();
export const tokenInput = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const answerIdentity = z.object({ questionRevisionId: identifier });
export const submissionInput = z.object({
    token: tokenInput,
    answers: z.array(z.discriminatedUnion("type", [
        answerIdentity.extend({ type: z.literal("rating"), value: z.number().int().min(1).max(5) }).strict(),
        answerIdentity.extend({ type: z.literal("binary"), value: z.boolean() }).strict(),
        answerIdentity.extend({ type: z.literal("text"), value: z.string().trim().max(1000) }).strict(),
    ])).max(4),
}).strict();

export const fixedQuestions: Question[] = [
    { id: "experience", revisionId: "experience-1", title: "Como você avalia sua experiência geral com o espaço?", type: "rating", required: true },
    { id: "improvements", revisionId: "improvements-1", title: "O que poderíamos melhorar?", type: "text", required: false },
];

export class ReviewError extends Error {
    constructor(readonly status: number, readonly code: string, message: string, readonly field?: string) {
        super(message);
    }
}

export function buildQuestions(previous: Question[], extras: z.infer<typeof editableQuestion>[]): Question[] {
    const seen = new Set<string>();
    return [...fixedQuestions, ...extras.map(({ id, title, type }) => {
        const old = id && previous.find((item) => item.id === id && !fixedQuestions.some((fixed) => fixed.id === id));
        if (id && (!old || seen.has(id))) {
            throw new ReviewError(422, "INVALID_QUESTION", "Confira as perguntas personalizadas.", "questions");
        }
        if (id) seen.add(id);
        return {
            id: id ?? randomUUID(), title, type, required: false,
            revisionId: old && old.title === title && old.type === type ? old.revisionId : randomUUID(),
        };
    })];
}

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function normalizeReviewPhone(value: string): string | null {
    const trimmed = value.trim();
    if (!/^\+?[\d ().-]+$/.test(trimmed)) return null;
    const digits = trimmed.replace(/\D/g, "");
    const brazilian = /^[1-9][1-9](?:9\d{8}|[2-5]\d{7})$/;
    if (!trimmed.startsWith("+") && brazilian.test(digits)) return `+55${digits}`;
    if (digits.startsWith("55") && brazilian.test(digits.slice(2))) return `+${digits}`;
    if (trimmed.startsWith("+") && !digits.startsWith("55") && /^[1-9]\d{7,14}$/.test(digits)) return `+${digits}`;
    return null;
}

type PeriodDate = { id: string; type: DateEventType; startDate: Date; endDate: Date };

export function reviewPeriod(approved: boolean, dates: PeriodDate[], now: Date) {
    const closing = dates.filter((date) => closingDateTypes.includes(date.type)).sort((a, b) => a.id.localeCompare(b.id));
    const revision = digest(JSON.stringify([approved, closing.map(({ id, type, startDate, endDate }) => [id, type, startDate, endDate])]));
    if (!approved || !closing.length || closing.some(({ startDate, endDate }) => !(endDate > startDate))) {
        return { revision, reason: approved ? "NO_DATES" : "NOT_APPROVED", availableOn: null, startDay: null, endDay: null } as const;
    }
    const isoDay = (milliseconds: number) => new Date(milliseconds).toISOString().slice(0, 10);
    const dayLength = 86_400_000;
    const end = Math.max(...closing.map((date) => +date.endDate));
    const availableDay = Math.floor(end / dayLength) + 1;
    return {
        revision, reason: civilDayNumber(localDateParts(now)) < availableDay ? "FUTURE" : null,
        availableOn: isoDay(availableDay * dayLength),
        startDay: isoDay(Math.min(...closing.map((date) => +date.startDate))), endDay: isoDay(end),
    } as const;
}

export function validateAnswers(questions: Question[], answers: z.infer<typeof submissionInput>["answers"]) {
    const posted = new Map(answers.map((answer) => [answer.questionRevisionId, answer]));
    if (posted.size !== answers.length || answers.some((answer) => !questions.some((question) => question.revisionId === answer.questionRevisionId && question.type === answer.type))) {
        throw new ReviewError(422, "INVALID_ANSWERS", "Confira as respostas da avaliação.", "answers");
    }
    return questions.flatMap((question) => {
        const answer = posted.get(question.revisionId);
        if (!answer || answer.value === "") {
            if (question.required) throw new ReviewError(422, "REQUIRED_ANSWER", "Selecione uma nota para a experiência geral.", question.revisionId);
            return [];
        }
        return [{
            questionRevisionId: question.revisionId,
            ratingValue: answer.type === "rating" ? answer.value : undefined,
            binaryValue: answer.type === "binary" ? answer.value : undefined,
            textValue: answer.type === "text" ? answer.value : undefined,
        }];
    });
}
