import { createHash, randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpForbiddenError } from "../../errors/errors-type/http-forbidden-error";
import { PAST_EVENT_DAY_MESSAGE } from "../../functions/wall-clock-datetime";

const db = vi.hoisted(() => ({
    proposal: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    proposalReview: { findUnique: vi.fn() },
    proposalOptionSet: { updateMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    proposalOptionAcceptance: { create: vi.fn(), findUnique: vi.fn() },
    document: { findFirst: vi.fn() },
    venue: { findUniqueOrThrow: vi.fn(), findUnique: vi.fn() },
    service: { findMany: vi.fn() },
    quote: vi.fn(),
    assertCanEdit: vi.fn(),
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
}));

vi.mock("../../services/prisma-client", () => ({ default: db }));
vi.mock("./quote-proposal/factory-quote-proposal", () => ({ createQuoteProposalUseCase: () => ({ execute: db.quote }) }));
vi.mock("./proposal-quote-authorizer", async (importOriginal) => ({
    ...await importOriginal<typeof import("./proposal-quote-authorizer")>(),
    ProposalQuoteAuthorizer: class { assert = db.assertCanEdit; },
}));

import {
    chooseProposalOption, confirmPublicProposalOption, previewPublicOptionAdjustment, readPublicProposalOptions, saveProposalOptions,
    proposalGeneralDetails, updateProposalGeneralDetails, writeProposalOptionEditor,
} from "./proposal-options";

const proposalId = randomUUID();
const optionId = randomUUID();
const code = randomBytes(16).toString("base64url");
const snapshot = {
    input: { id: optionId, name: "Sábado · 6 horas", guestNumber: 50, exemptGuestCount: 5, extraHourCourtesyQuantity: 1, extraHourPriceCents: 25000 },
    startDate: "2026-12-12T16:00:00.000Z",
    endDate: "2026-12-12T22:00:00.000Z",
    quote: { basePrice: 3000, extraHoursQty: 1, extraHourPrice: 250, minimumApplied: false },
    totalAmount: 3250, discountAmount: 0, discountPercent: 0, services: [],
};

describe("opções publicadas", () => {
    const proposal = {
        id: proposalId, approved: false, paid: false, termsAccepted: false,
        optionSet: {
            publishedRevision: 2, selectedOptionId: null as string | null,
            choiceDigest: createHash("sha256").update(code).digest("hex"),
            published: [{ ...snapshot, confirmationLink: true }], draft: [{ name: "Preço em negociação" }],
        },
    };
    const choice = chooseProposalOption.parse({ revision: 2, optionId });

    beforeEach(() => {
        vi.resetAllMocks();
        db.proposal.findUnique.mockResolvedValue(structuredClone(proposal));
        db.proposal.findUniqueOrThrow.mockResolvedValue(proposal);
        db.$transaction.mockImplementation(async (callback) => callback(db));
        db.proposalOptionSet.updateMany.mockResolvedValue({ count: 1 });
    });

    it("exibe apenas a versão publicada e omite a autorização", async () => {
        const result = await readPublicProposalOptions(proposalId);
        expect(result?.options).toMatchObject([{ id: optionId, totalAmount: 3250, guestNumber: 50, halfGuestCount: 0 }]);
        expect(JSON.stringify(result)).not.toMatch(/Preço em negociação|choiceDigest|extraHourPriceCents/);
    });

    it("grava os dados gerais sem gravar preço ou revisar as opções", async () => {
        const details = proposalGeneralDetails.parse({
            completeClientName: "Cliente", completeCompanyName: "", email: "", whatsapp: "11999999999",
            description: "Confraternização", knowsVenue: true, trafficSource: "FRIEND",
        });
        await updateProposalGeneralDetails(proposalId, "editor", details);
        expect(db.proposal.update).toHaveBeenCalledWith({
            where: { id: proposalId }, data: { ...details, email: null },
        });
        expect(db.proposalOptionSet.updateMany).not.toHaveBeenCalled();
        expect(db.quote).not.toHaveBeenCalled();
        expect(proposalGeneralDetails.safeParse({ ...details, totalAmount: 0 }).success).toBe(false);

        db.proposal.update.mockClear();
        db.assertCanEdit.mockRejectedValueOnce(new HttpForbiddenError("Sem permissão"));
        await expect(updateProposalGeneralDetails(proposalId, "outro-usuário", details)).rejects.toMatchObject({ statusCode: 403 });
        expect(db.proposal.update).not.toHaveBeenCalled();
    });

    it("rejeita uma escolha feita em uma versão antiga", async () => {
        await expect(confirmPublicProposalOption(proposalId, { ...choice, revision: 1 }))
            .rejects.toMatchObject({ statusCode: 409 });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it("grava a composição escolhida sem aprovar a reserva", async () => {
        await expect(confirmPublicProposalOption(proposalId, choice)).resolves.toEqual({ selectedOptionId: optionId });
        expect(db.proposalOptionAcceptance.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ proposalId, revision: 2, optionId, snapshot: expect.objectContaining(snapshot) }),
        });
        const { data } = db.proposal.update.mock.calls[0][0];
        expect(data).toMatchObject({ totalAmount: 3250, guestNumber: 50, exemptGuestCount: 5, extraHourPriceCents: 25000 });
        expect(data).not.toHaveProperty("approved");
    });

    it("simula sem gravar e confirma apenas a composição revisada", async () => {
        const source = {
            ...proposal, venueId: "venue", type: "EVENT",
            optionSet: { ...proposal.optionSet, published: [{
                ...snapshot, input: { ...snapshot.input, date: "2026-12-12", serviceIds: [], serviceHours: [] },
            }] },
        };
        db.proposal.findUnique.mockResolvedValue(source);
        db.venue.findUnique.mockResolvedValue({ id: "venue", pricingModel: "PER_PERSON" });
        db.venue.findUniqueOrThrow.mockResolvedValue({ maxGuest: 100 });
        db.service.findMany.mockResolvedValue([]);
        db.quote.mockResolvedValue({ data: { ...snapshot.quote, totalAmount: 3600 } });
        const input = { startDay: "2026-12-13", endDay: "2026-12-13", startHour: "16:00", endHour: "22:00", guestNumber: 60 };
        const now = new Date("2026-12-12T15:00:00.000Z");
        const preview = await previewPublicOptionAdjustment(proposalId, { revision: 2, optionId, adjustment: input }, now);
        expect(preview.option).toMatchObject({ guestNumber: 60, totalAmount: 3600 });
        expect(db.proposal.update).not.toHaveBeenCalled();
        await expect(confirmPublicProposalOption(proposalId, {
            ...choice, reviewedAdjustment: { input, key: "stale" },
        }, now)).rejects.toMatchObject({ statusCode: 409 });
        await confirmPublicProposalOption(proposalId, { ...choice, reviewedAdjustment: { input, key: preview.key! } }, now);
        expect(db.proposal.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ guestNumber: 60, totalAmount: 3600 }),
        }));
        expect(source.optionSet.published[0].totalAmount).toBe(3250);
    });

    it("aceita nova tentativa idêntica e recusa outra opção concorrente", async () => {
        db.proposalOptionSet.updateMany.mockResolvedValue({ count: 0 });
        db.proposalOptionSet.findUnique.mockResolvedValue({
            publishedRevision: 2, selectedOptionId: optionId,
        });
        await expect(confirmPublicProposalOption(proposalId, choice)).resolves.toEqual({ selectedOptionId: optionId });
        db.proposalOptionSet.findUnique.mockResolvedValue({ publishedRevision: 2, selectedOptionId: randomUUID() });
        await expect(confirmPublicProposalOption(proposalId, choice)).rejects.toMatchObject({ statusCode: 409 });
        expect(db.proposal.update).not.toHaveBeenCalled();
    });

    it("recusa ajuste do cliente em dia anterior a hoje", async () => {
        const now = new Date("2026-12-09T15:00:00.000Z");
        const input = { startDay: "2026-12-08", endDay: "2026-12-08", startHour: "16:00", endHour: "22:00", guestNumber: 60 };
        await expect(previewPublicOptionAdjustment(proposalId, {
            revision: 2, optionId, adjustment: input,
        }, now)).rejects.toMatchObject({ statusCode: 400, message: PAST_EVENT_DAY_MESSAGE });
        await expect(confirmPublicProposalOption(proposalId, {
            ...choice, reviewedAdjustment: { input, key: "qualquer" },
        }, now)).rejects.toMatchObject({ statusCode: 400, message: PAST_EVENT_DAY_MESSAGE });
        expect(db.proposal.findUnique).not.toHaveBeenCalled();
        expect(db.proposal.update).not.toHaveBeenCalled();
    });

});

it("persiste opção incompleta sem consultar a cotação ou mudar a publicação", async () => {
    const updatedAt = new Date();
    const proposal = { id: proposalId, type: "EVENT", updatedAt };
    db.proposal.findUnique.mockResolvedValue(proposal);
    db.proposal.findUniqueOrThrow.mockResolvedValue(proposal);
    db.proposalOptionSet.findUnique.mockResolvedValue({ draftRevision: 3, publishedRevision: 2, selectedOptionId: null });
    db.proposalOptionSet.updateMany.mockResolvedValue({ count: 1 });
    db.$transaction.mockImplementation(async (callback) => callback(db));
    const request = saveProposalOptions.parse({
        revision: 3, review: false,
        options: [{ id: optionId, name: "Alternativa", date: "", startHour: "", endHour: "", guestNumber: 0 }],
    });
    await expect(writeProposalOptionEditor(proposalId, "user", request)).resolves.toMatchObject({
        revision: 4, publishedRevision: 2, options: request.options,
    });
    const { data } = db.proposalOptionSet.updateMany.mock.lastCall![0];
    expect(data).toEqual({ draftRevision: 4, draft: request.options });
});

it("exige uma nova revisão quando o preço muda antes da publicação", async () => {
    vi.clearAllMocks();
    const proposal = { id: proposalId, venueId: "venue", type: "EVENT", updatedAt: new Date() };
    db.proposal.findUnique.mockResolvedValue(proposal);
    db.proposal.findUniqueOrThrow.mockResolvedValue(proposal);
    db.venue.findUniqueOrThrow.mockResolvedValue({ maxGuest: 100 });
    db.service.findMany.mockResolvedValue([]);
    db.proposalOptionSet.findUnique.mockResolvedValue({ draftRevision: 0, publishedRevision: 0, selectedOptionId: null });
    db.proposalOptionSet.updateMany.mockResolvedValue({ count: 1 });
    db.$transaction.mockImplementation(async (callback) => callback(db));
    db.quote.mockResolvedValueOnce({ data: { ...snapshot.quote, totalAmount: 3250 } })
        .mockResolvedValueOnce({ data: { ...snapshot.quote, totalAmount: 3300 } });
    const request = saveProposalOptions.parse({
        revision: 0, review: true,
        options: [{ id: optionId, name: "Sábado", date: "2026-12-12", startHour: "16:00", endHour: "22:00", guestNumber: 50 }],
    });
    const review = await writeProposalOptionEditor(proposalId, "user", request);
    expect(review.reviewKey).toBeTruthy();
    await expect(writeProposalOptionEditor(proposalId, "user", {
        ...request, revision: review.revision, reviewKey: review.reviewKey, publish: true,
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(db.proposalOptionSet.updateMany).toHaveBeenCalledTimes(1);
});

it("publica a mesma cópia de cardápio revisada, mesmo com catálogo alterado entre requisições", async () => {
    vi.clearAllMocks();
    const serviceId = randomUUID();
    const proposal = { id: proposalId, venueId: "venue", type: "EVENT", updatedAt: new Date() };
    const catalog = { id: serviceId, name: "Buffet Essencial", menu: [
        { name: "Entradas", items: [{ name: "Croquete de costela" }] },
    ], gallery: [] };
    db.proposal.findUnique.mockResolvedValue(proposal);
    db.proposal.findUniqueOrThrow.mockResolvedValue(proposal);
    db.venue.findUniqueOrThrow.mockResolvedValue({ maxGuest: 100 });
    db.service.findMany.mockResolvedValue([catalog]);
    db.proposalOptionSet.findUnique.mockResolvedValue({ draftRevision: 0, publishedRevision: 0, selectedOptionId: null });
    db.proposalOptionSet.updateMany.mockResolvedValue({ count: 1 });
    db.$transaction.mockImplementation(async (callback) => callback(db));
    db.quote.mockResolvedValue({ data: { ...snapshot.quote, totalAmount: 10730, serviceLines: [
        { serviceId, pricingType: "PER_PERSON", unitPrice: 145, quantity: 80, halfQuantity: 8, courtesyQuantity: 2, amount: 10730 },
    ] } });
    const request = saveProposalOptions.parse({
        revision: 0, review: true,
        options: [{ id: optionId, name: "Essencial", date: "2027-05-16", startHour: "17:00", endHour: "23:00",
            guestNumber: 80, serviceIds: [serviceId] }],
    });
    const review = await writeProposalOptionEditor(proposalId, "user", request);
    expect(review.reviewKey).toBeTruthy();
    expect(review.options[0].serviceMenus?.[serviceId][0].items[0]).toEqual({
        id: expect.any(String), name: "Croquete de costela",
    });
    const optionSet = { draftRevision: 1, publishedRevision: 0, selectedOptionId: null, draft: review.options };
    db.proposal.findUnique.mockResolvedValue({ ...proposal, optionSet });
    db.proposalOptionSet.findUnique.mockResolvedValue(optionSet);
    db.service.findMany.mockResolvedValue([{ ...catalog, menu: [{ name: "Entradas", items: [{ name: "Bruschetta" }] }] }]);
    const published = await writeProposalOptionEditor(proposalId, "user", {
        ...request, revision: review.revision, publish: true, reviewKey: review.reviewKey, options: review.options,
    });
    expect(published.preview[0].services[0]).toMatchObject({
        amount: 10730, menu: review.options[0].serviceMenus?.[serviceId],
    });
});
