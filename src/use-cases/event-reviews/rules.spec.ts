import { describe, expect, it } from "vitest";
import { buildQuestions, fixedQuestions, normalizeReviewPhone, readQuestions, reviewPeriod, submissionInput, validateAnswers } from "./rules";

describe("questionário pós-evento", () => {
    it("preserva revisões na reordenação e separa versões incompatíveis", () => {
        const initial = buildQuestions(fixedQuestions, [{ type: "binary", title: "Indicaria o espaço?" }, { type: "text", title: "Outro comentário?" }]);
        const [first, second] = initial.slice(2);
        expect(buildQuestions(readQuestions(initial), [{ id: second.id, title: second.title, type: second.type }, { id: first.id, title: first.title, type: first.type }]).slice(2)).toEqual([second, first]);
        const changed = buildQuestions(initial, [{ id: first.id, title: first.title, type: "rating" }])[2];
        expect(changed.id).toBe(first.id);
        expect(changed.revisionId).not.toBe(first.revisionId);
        expect(() => buildQuestions(initial, [{ id: "experience", title: "Outra", type: "text" }])).toThrow();
    });

    it("valida os três tipos, preserva Não e omite texto em branco", () => {
        const questions = buildQuestions(fixedQuestions, [{ type: "binary", title: "Indicaria?" }]);
        const answers = submissionInput.parse({ token: "a".repeat(43), answers: [
            { questionRevisionId: "experience-1", type: "rating", value: 4 },
            { questionRevisionId: "improvements-1", type: "text", value: "   " },
            { questionRevisionId: questions[2].revisionId, type: "binary", value: false },
        ] }).answers;
        expect(validateAnswers(questions, answers)).toEqual([
            { questionRevisionId: "experience-1", ratingValue: 4 }, { questionRevisionId: questions[2].revisionId, binaryValue: false },
        ]);
        expect(() => validateAnswers(questions, answers.slice(1))).toThrow(/Selecione uma nota/);
        expect(() => validateAnswers(questions, [...answers, answers[0]])).toThrow(/Confira as respostas/);
        expect(() => submissionInput.parse({ token: "a".repeat(43), answers: [{ questionRevisionId: "experience-1", type: "rating", value: 6 }] })).toThrow();
    });
});

describe("elegibilidade pós-evento", () => {
    const dates = [
        { id: "one", type: "EVENT" as const, startDate: new Date("2026-11-14T23:00:00Z"), endDate: new Date("2026-11-15T02:00:00Z") },
        { id: "two", type: "PRODUCTION" as const, startDate: new Date("2026-11-15T10:00:00Z"), endDate: new Date("2026-11-15T12:00:00Z") },
        { id: "visit", type: "VISIT" as const, startDate: new Date("2026-11-30T10:00:00Z"), endDate: new Date("2026-11-30T12:00:00Z") },
    ];

    it("espera o dia seguinte ao último fechamento no fuso da operação", () => {
        expect(reviewPeriod(true, dates, new Date("2026-11-16T02:59:59Z"))).toMatchObject({ reason: "FUTURE", availableOn: "2026-11-16" });
        expect(reviewPeriod(true, dates, new Date("2026-11-16T03:00:00Z"))).toMatchObject({ reason: null, startDay: "2026-11-14", endDay: "2026-11-15" });
        expect(reviewPeriod(false, dates, new Date()).reason).toBe("NOT_APPROVED");
        expect(reviewPeriod(true, dates.slice(2), new Date()).reason).toBe("NO_DATES");
        expect(reviewPeriod(true, dates, new Date()).revision).not.toBe(reviewPeriod(true, dates.slice(1), new Date()).revision);
    });

    it("normaliza a formatação sem aceitar entradas incompletas", () => {
        expect(normalizeReviewPhone("(11) 99999-0184")).toBe("+5511999990184");
        expect(normalizeReviewPhone("+55 11 99999-0184")).toBe("+5511999990184");
        expect(normalizeReviewPhone("1234")).toBeNull();
        expect(normalizeReviewPhone("111aaa2222")).toBeNull();
    });
});
