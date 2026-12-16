import type { Prisma, PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
    acceptSellerIncentive, effectiveSellerRate, listSellerIncentives, matchesSellerIncentiveDates,
    projectActiveSellerIncentives, publishSellerIncentive, resolveSellerIncentiveRate, retireSellerIncentive,
    sellerIncentiveBody,
} from "./seller-incentives";

const scope = { venueId: "space", partnershipId: "seller" };
const film = "film";
const day = (value: string) => new Date(value);
const monday = { startDate: day("2027-11-01T09:00:00Z"), endDate: day("2027-11-01T18:00:00Z") };
const offer = { eventFrom: "2027-01-01", eventThrough: "2027-11-30", weekdays: "1,2,3,4", confirmThrough: "2027-10-31" };
const beforeDeadline = day("2027-11-01T02:59:59Z");
const afterDeadline = day("2027-11-01T03:00:00Z");

describe("incentivo do vendedor", () => {
    it("compara as datas do evento e permite confirmar até o fim do dia em São Paulo", () => {
        expect(matchesSellerIncentiveDates(offer, monday, beforeDeadline)).toBe(true);
        expect(matchesSellerIncentiveDates(offer, monday, afterDeadline)).toBe(false);
        expect(matchesSellerIncentiveDates({ ...offer, confirmThrough: null }, monday, afterDeadline)).toBe(true);
        expect(matchesSellerIncentiveDates(offer,
            { startDate: day("2027-11-05T09:00:00Z"), endDate: day("2027-11-05T18:00:00Z") }, beforeDeadline)).toBe(false);
        expect(matchesSellerIncentiveDates(offer,
            { startDate: day("2027-12-01T09:00:00Z"), endDate: day("2027-12-01T18:00:00Z") }, beforeDeadline)).toBe(false);
    });

    it("avalia todos os dias ocupados e trata meia-noite final como exclusiva", () => {
        const thursday = day("2027-11-04T22:00:00Z");
        expect(matchesSellerIncentiveDates(offer,
            { startDate: thursday, endDate: day("2027-11-05T00:00:00Z") }, beforeDeadline)).toBe(true);
        expect(matchesSellerIncentiveDates(offer,
            { startDate: thursday, endDate: day("2027-11-05T00:00:01Z") }, beforeDeadline)).toBe(false);
    });

    it("valida intervalo completo com datas civis reais", () => {
        const draft = { ...offer, rentalCategoryId: "59fce83c-cb48-4dce-acff-5a5f0cd4a752",
            name: "Filmagem", rateBps: 1200, partnershipId: null, weekdays: [1, 2, 3, 4] };
        expect(sellerIncentiveBody.safeParse(draft).success).toBe(true);
        expect(sellerIncentiveBody.safeParse({ ...draft, eventFrom: "2027-02-30" }).success).toBe(false);
        expect(sellerIncentiveBody.safeParse({ ...draft, eventThrough: null }).success).toBe(false);
        expect(sellerIncentiveBody.safeParse({ ...draft, eventFrom: "2027-12-01" }).success).toBe(false);
    });

    it("escolhe o maior incentivo elegível sem baixar o padrão do vendedor", async () => {
        const accepted = (id: string, rateBps: number, weekdays = offer.weekdays) => ({
            id, versionId: `version-${id}`, version: { ...offer, rentalCategoryId: film, rateBps, weekdays },
        });
        const db = {
            partnership: { findFirst: vi.fn(async () => ({ rateBps: 800 })) },
            venueRentalCategory: { findMany: vi.fn(async () => [{ id: film }]) },
            sellerCategoryRate: { findMany: vi.fn(async () => [{ rentalCategoryId: film, rateBps: 700 }]) },
            sellerIncentiveAcceptance: {
                findMany: vi.fn(async () => [accepted("a", 1100), accepted("b", 1200), accepted("c", 1300, "5")]),
            },
        };
        expect(effectiveSellerRate(800, 700)).toBe(800);
        expect(effectiveSellerRate(800, 1000)).toBe(1000);
        const client = db as unknown as Prisma.TransactionClient;
        await expect(resolveSellerIncentiveRate(client, scope, 700, film, monday, beforeDeadline)).resolves.toEqual({
            rateBps: 1200, rateOrigin: "INCENTIVE", rentalCategoryId: film,
            incentiveVersionId: "version-b", incentiveAcceptanceId: "b",
        });
        await expect(resolveSellerIncentiveRate(client, scope, 700, film, monday, afterDeadline)).resolves.toMatchObject({
            rateBps: 800, rateOrigin: "GENERAL",
        });
        await expect(resolveSellerIncentiveRate(client, scope, 700, null, monday, beforeDeadline)).resolves.toEqual({
            rateBps: 800, rateOrigin: "GENERAL", rentalCategoryId: null,
        });
    });

    it("confere público e sessão e mantém o aceite anterior idempotente", async () => {
        const accepted = { id: "accepted" };
        const db = {
            $queryRaw: vi.fn(),
            $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(db)),
            partnership: { findFirst: vi.fn(async () => ({ rateBps: 800 })) },
            sellerIncentiveVersion: { findFirst: vi.fn(async () => ({ ...offer, retiredAt: new Date() })) },
            sellerIncentiveAcceptance: { findUnique: vi.fn(async () => accepted), create: vi.fn() },
        };
        const client = db as unknown as PrismaClient;
        await expect(acceptSellerIncentive(client, scope, "account", "version")).resolves.toEqual(accepted);
        expect(db.partnership.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ sellerAccountId: "account", venueId: "space", enabled: true }),
        }));
        expect(db.sellerIncentiveVersion.findFirst).toHaveBeenCalledWith({
            where: { id: "version", venueId: "space", OR: [{ partnershipId: null }, { partnershipId: "seller" }] },
        });
        expect(db.sellerIncentiveAcceptance.create).not.toHaveBeenCalled();
        db.sellerIncentiveVersion.findFirst.mockResolvedValueOnce(null as never);
        await expect(acceptSellerIncentive(client, scope, "account", "other-version")).rejects.toMatchObject({ status: 404 });
    });

    it("projeta só os aceites vigentes e preserva o histórico fora da lista", () => {
        const publishedAt = day("2026-01-01T12:00:00Z");
        const acceptedAt = day("2026-12-01T12:00:00Z");
        const base = {
            name: "Filmagem", rentalCategoryId: film, rateBps: 1200, weekdays: "3",
            eventFrom: null as string | null, eventThrough: null as string | null, confirmThrough: null as string | null,
            publishedAt, retiredAt: null as Date | null,
        };
        const row = (id: string, extra: Partial<typeof base> = {}, when = acceptedAt) => ({
            acceptedAt: when, version: { ...base, id, ...extra },
        });
        const categories = [
            { id: film, name: "Filmagem", archivedAt: null },
            { id: "arquivo", name: "Arquivada", archivedAt: day("2026-12-01T12:00:00Z") },
        ];
        const onDeadline = day("2026-12-17T02:59:59Z");
        const after = day("2026-12-17T03:00:00Z");
        const inclusive = projectActiveSellerIncentives(onDeadline, 800, categories, [], [
            row("no-dia", { confirmThrough: "2026-12-16", eventFrom: "2026-12-16", eventThrough: "2026-12-16" }),
        ]);
        expect(inclusive.map(({ id, nextLimitOn }) => [id, nextLimitOn])).toEqual([["no-dia", "2026-12-16"]]);
        expect(projectActiveSellerIncentives(after, 800, categories, [], [
            row("venceu", { confirmThrough: "2026-12-16", eventFrom: "2026-12-16", eventThrough: "2026-12-20", weekdays: "0,1,2,3,4,5,6" }),
        ])).toEqual([]);
        const open = projectActiveSellerIncentives(onDeadline, 800, categories, [], [
            row("sem-prazo", { weekdays: "1,2,3,4" }),
            row("futura", { eventFrom: "2027-01-04", eventThrough: "2027-01-08", weekdays: "1", confirmThrough: "2027-01-08" }),
            row("dias", { eventFrom: "2026-12-16", eventThrough: "2026-12-18", weekdays: "1" }),
            row("aposentada", { retiredAt: day("2026-12-10T12:00:00Z"), weekdays: "0,1,2,3,4,5,6" }),
            row("arquivada", { rentalCategoryId: "arquivo", weekdays: "0,1,2,3,4,5,6" }),
        ]);
        expect(open.map(({ id, nextLimitOn }) => [id, nextLimitOn])).toEqual([
            ["futura", "2027-01-08"],
            ["sem-prazo", null],
        ]);
        expect(projectActiveSellerIncentives(onDeadline, 800, categories, [{ rentalCategoryId: film, rateBps: 1300 }], [
            row("coberta"),
        ])).toEqual([]);
        expect(projectActiveSellerIncentives(onDeadline, 1200, categories, [], [row("igual", { rateBps: 1200, weekdays: "0,1,2,3,4,5,6" })])).toEqual([]);
    });

    it("devolve a data civil e os vigentes sem tirar oferta ou histórico", async () => {
        const acceptedAt = day("2026-12-01T12:00:00Z");
        const current = {
            id: "viva", name: "Filmagem", rentalCategoryId: film, partnershipId: null, rateBps: 1200,
            eventFrom: null, eventThrough: null, weekdays: "0,1,2,3,4,5,6", confirmThrough: null,
            publishedAt: acceptedAt, retiredAt: null,
        };
        const retired = { ...current, id: "antiga", retiredAt: day("2026-12-02T12:00:00Z") };
        const db = {
            partnership: { findFirst: vi.fn(async () => ({ rateBps: 800 })) },
            venueRentalCategory: { findMany: vi.fn(async () => [{ id: film, name: "Filmagem", archivedAt: null }]) },
            sellerCategoryRate: { findMany: vi.fn(async () => []) },
            sellerIncentiveVersion: { findMany: vi.fn(async () => [current]) },
            sellerIncentiveAcceptance: { findMany: vi.fn(async () => [
                { versionId: current.id, acceptedAt, version: current },
                { versionId: retired.id, acceptedAt, version: retired },
            ]) },
        };
        const list = await listSellerIncentives(db as unknown as Prisma.TransactionClient, scope, "account");
        expect(list.generalRateBps).toBe(800);
        expect(list.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(list.offers.map(({ id }) => id)).toEqual(["viva"]);
        expect(list.history.map(({ id }) => id)).toEqual(["viva", "antiga"]);
        expect(list.activeAccepted.map(({ id, categoryName }) => [id, categoryName])).toEqual([["viva", "Filmagem"]]);
        expect(db.sellerIncentiveAcceptance.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ partnershipId: "seller" }),
        }));
    });
});

const categoryId = "59fce83c-cb48-4dce-acff-5a5f0cd4a752";
const houseDraft = {
    name: "Filmagem", rentalCategoryId: categoryId, partnershipId: null as string | null,
    rateBps: 1200, eventFrom: null, eventThrough: null, weekdays: [1, 2, 3, 4], confirmThrough: null,
};

function publishStore(options: {
    sellers?: { id: string; rateBps: number }[];
    rates?: { partnershipId: string; rateBps: number }[];
    previous?: Record<string, unknown> | null;
    nextId?: string;
    notice?: (data: { partnershipId: string; sourceKey: string; kind: string }) => Promise<unknown>;
}) {
    const notices: { partnershipId: string; venueId: string; kind: string; sourceKey: string }[] = [];
    const db = {
        $queryRaw: vi.fn(),
        $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(db)),
        venueRentalCategory: { findFirst: vi.fn(async () => ({ id: categoryId })) },
        partnership: {
            findFirst: vi.fn(async () => ({ id: "seller-a" })),
            findMany: vi.fn(async () => options.sellers ?? []),
        },
        sellerCategoryRate: { findMany: vi.fn(async () => options.rates ?? []) },
        sellerIncentiveVersion: {
            findFirst: vi.fn(async () => options.previous ?? null),
            update: vi.fn(),
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: options.nextId ?? "version-1", ...data })),
        },
        sellerNotice: {
            create: vi.fn(async ({ data }: { data: { partnershipId: string; venueId: string; kind: string; sourceKey: string } }) => {
                if (options.notice) return options.notice(data);
                notices.push(data);
                return data;
            }),
        },
    };
    return { db: db as unknown as PrismaClient, notices };
}

describe("aviso ao publicar incentivo", () => {
    it("avisa quem está abaixo do padrão e ignora oferta exclusiva para o outro vínculo", async () => {
        const house = publishStore({
            sellers: [{ id: "low", rateBps: 800 }, { id: "high", rateBps: 1500 }],
            rates: [{ partnershipId: "low", rateBps: 900 }, { partnershipId: "high", rateBps: 700 }],
        });
        await publishSellerIncentive(house.db, "space", houseDraft);
        expect(house.notices).toEqual([{
            partnershipId: "low", venueId: "space", kind: "INCENTIVE_OFFER", sourceKey: "incentive:version-1",
        }]);
        expect(JSON.stringify(house.notices)).not.toMatch(/1200|%/);
        expect(house.db.partnership.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.not.objectContaining({ id: expect.anything() }),
        }));

        const exclusive = publishStore({ sellers: [{ id: "seller-a", rateBps: 800 }] });
        await publishSellerIncentive(exclusive.db, "space", { ...houseDraft, partnershipId: "seller-a", rateBps: 1200 });
        expect(exclusive.db.partnership.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "seller-a" }),
        }));
        expect(exclusive.notices.map((notice) => notice.partnershipId)).toEqual(["seller-a"]);
    });

    it("publica sem aviso quando ninguém supera o padrão e quando não há vendedor", async () => {
        const tied = publishStore({
            sellers: [{ id: "tied", rateBps: 800 }],
            rates: [{ partnershipId: "tied", rateBps: 1200 }],
        });
        await expect(publishSellerIncentive(tied.db, "space", houseDraft)).resolves.toMatchObject({ id: "version-1" });
        expect(tied.notices).toEqual([]);
        const empty = publishStore({ sellers: [] });
        await expect(publishSellerIncentive(empty.db, "space", houseDraft)).resolves.toMatchObject({ rateBps: 1200 });
        expect(empty.notices).toEqual([]);
        expect(empty.db.sellerNotice.create).not.toHaveBeenCalled();
    });

    it("não duplica a mesma versão, avisa a revisão nova e encerrar não grava aviso", async () => {
        const sameTerms = { ...houseDraft, weekdays: "1,2,3,4" };
        const same = publishStore({ previous: { id: "old", retiredAt: null, ...sameTerms }, sellers: [{ id: "low", rateBps: 800 }] });
        await expect(publishSellerIncentive(same.db, "space", houseDraft, "old")).resolves.toMatchObject({ id: "old" });
        expect(same.db.sellerIncentiveVersion.create).not.toHaveBeenCalled();
        expect(same.notices).toEqual([]);

        const revision = publishStore({
            previous: { id: "old", retiredAt: null, ...sameTerms, rateBps: 1100 },
            sellers: [{ id: "low", rateBps: 800 }],
            nextId: "version-2",
        });
        await publishSellerIncentive(revision.db, "space", houseDraft, "old");
        expect(revision.db.sellerIncentiveVersion.update).toHaveBeenCalled();
        expect(revision.notices.map((notice) => notice.sourceKey)).toEqual(["incentive:version-2"]);

        const retire = publishStore({});
        retire.db.sellerIncentiveVersion.findFirst.mockResolvedValueOnce({ retiredAt: null } as never);
        await retireSellerIncentive(retire.db, "space", "version-1");
        expect(retire.db.sellerNotice.create).not.toHaveBeenCalled();
    });

    it("trata aviso repetido como já gravado e desfaz a publicação se o aviso falhar", async () => {
        const duplicate = publishStore({
            sellers: [{ id: "low", rateBps: 800 }],
            notice: async () => { throw { code: "P2002" }; },
        });
        await expect(publishSellerIncentive(duplicate.db, "space", houseDraft)).resolves.toMatchObject({ id: "version-1" });
        const broken = publishStore({
            sellers: [{ id: "low", rateBps: 800 }],
            notice: async () => { throw new Error("banco"); },
        });
        await expect(publishSellerIncentive(broken.db, "space", houseDraft)).rejects.toThrow("banco");
    });
});
