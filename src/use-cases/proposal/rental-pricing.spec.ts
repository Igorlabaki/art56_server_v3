import { PrismaClient, SeasonalFee, VenueRentalCategory } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { PrismaDateEventRepository } from "../../repositories/in-prisma/date-event-in-prisma-repository";
import { calculateRentalAmounts, rentalWrite, resolveRental, validateRentalPeriod } from "./rental-pricing";
import prisma from "../../services/prisma-client";

vi.mock("../../services/prisma-client", () => ({ default: { venueRentalCategory: { findFirst: vi.fn() } } }));

const at = (day: number, hour: number, minutes = 0) => new Date(Date.UTC(2026, 11, day, hour, minutes));
const category: VenueRentalCategory = {
    id: "category", venueId: "venue", name: "Ensaio editorial", proposalType: "PRODUCTION", unit: "PER_HOUR",
    stay: false, rateCents: 35000, minimumCents: 105000, minimumMinutes: 180,
    weekdays: "1,2,3,4,5", version: 1, initialKey: null, archivedAt: null, publicEnabled: false,
    createdAt: at(1, 0), updatedAt: at(1, 0),
};
const venue = { id: "venue", pricingModel: "PER_PERSON" as const, pricePerPerson: 120, maxGuest: 100 };
const period = { startDate: at(8, 9), endDate: at(8, 13, 30) };

describe("locação por categoria", () => {
    it("cobra minutos de locação, independentemente da quantidade de integrantes da equipe", () => {
        const context = { ...period, venue, category, linked: false };
        const input = { guestNumber: 7, services: 0 };
        const quote = calculateRentalAmounts(context, input, [], []);
        expect(quote).toMatchObject({
            basePrice: 1575, totalAmount: 1575,
            rentalPricing: { name: "Ensaio editorial", quantity: 270, rateCents: 35000, subtotalCents: 157500 },
        });
        expect(calculateRentalAmounts(context, { ...input, guestNumber: 30 }, [], []).basePrice).toBe(1575);
    });

    it("aplica o adicional da própria categoria e soma serviços depois do maior piso", () => {
        const friday = { startDate: at(11, 9), endDate: at(11, 13, 30) };
        const context = { ...friday, venue, category, linked: false };
        const fee: SeasonalFee = {
            id: "fee", venueId: venue.id, rentalCategoryId: category.id, type: "SURCHARGE",
            title: "Sexta-feira", fee: 15, startDay: null, endDay: null, affectedDays: "friday",
        };
        expect(calculateRentalAmounts(context, { guestNumber: 10, services: 0 }, [fee], []).basePrice).toBe(1811.25);
        const periods = [
            { startDay: "01/12", endDay: "31/12", price: 1900 },
            { startDay: "05/12", endDay: "18/12", price: 2000 },
        ];
        expect(calculateRentalAmounts(context, { guestNumber: 10, services: 500 }, [fee], periods)).toMatchObject({
            basePrice: 2000, totalAmount: 2500, minimumApplied: true,
        });
    });

    it("rejeita sábado e duração curta e permite o limite da meia-noite", () => {
        expect(() => validateRentalPeriod({ startDate: at(12, 9), endDate: at(12, 13) }, category)).toThrow(/dias selecionados/);
        expect(() => validateRentalPeriod({ startDate: at(8, 9), endDate: at(8, 11) }, category)).toThrow(/180 minutos/);
        expect(() => validateRentalPeriod({ startDate: at(11, 21), endDate: at(12, 0) }, category)).not.toThrow();
        expect(() => validateRentalPeriod({ startDate: at(11, 21), endDate: at(12, 1) }, category)).toThrow(/meia-noite/);
    });

    it("resolve o vínculo legado só para o tipo compatível e dá precedência à escolha explícita", async () => {
        const lookup = vi.mocked(prisma.venueRentalCategory.findFirst);
        lookup.mockImplementation(async ({ where }) => where?.id === "events"
            ? { ...category, id: "events", proposalType: "EVENT", unit: "PER_PERSON", name: "Eventos" } : category);
        const linked = { ...venue, legacyRentalCategoryId: "events" };
        const resolved = await resolveRental(linked, "EVENT", period, undefined, true);
        expect(rentalWrite(resolved, { guestNumber: 10 }, 1200)).toMatchObject({
            rentalCategoryId: "events", rentalPricing: { unit: "PER_PERSON", rateCents: 12000, subtotalCents: 120000 },
        });
        await expect(resolveRental(linked, "PRODUCTION", period, undefined, true)).resolves.toBeNull();
        await expect(resolveRental(linked, "PRODUCTION", period, category.id, true)).resolves.toMatchObject({ linked: false });
    });

    it("usa Estadia no fluxo de pernoite da API de diária", async () => {
        vi.mocked(prisma.venueRentalCategory.findFirst).mockResolvedValueOnce({
            ...category, id: "stay", name: "Estadia", proposalType: "OVERNIGHT", unit: "PER_DAY",
            stay: true, weekdays: "0,1,2,3,4,5,6", minimumMinutes: null,
        });
        const house = { ...venue, legacyRentalCategoryId: "stay", pricingModel: "PER_DAY" as const, hasOvernightStay: true, pricePerDay: 800 };
        const stay = await resolveRental(house, "OVERNIGHT", { startDate: at(11, 14), endDate: at(13, 12), nights: 2 }, undefined, true);
        expect(rentalWrite(stay, { guestNumber: 4 }, 1600).rentalPricing).toMatchObject({ name: "Estadia", unit: "PER_DAY", quantity: 2 });
    });
});

describe("agenda compartilhada", () => {
    it("detecta a interseção parcial e aceita reservas consecutivas", async () => {
        const current = { startDate: at(8, 9), endDate: at(8, 11) };
        const findFirst = vi.fn(({ where }) => Promise.resolve(
            current.endDate > where.endDate.gt && current.startDate < where.startDate.lt ? current : null,
        ));
        const repository = new PrismaDateEventRepository({ dateEvent: { findFirst } } as unknown as PrismaClient);
        await expect(repository.checkAvailability({ venueId: "venue", startDate: at(8, 10), endDate: at(8, 12) })).resolves.toEqual(current);
        await expect(repository.checkAvailability({ venueId: "venue", startDate: at(8, 11), endDate: at(8, 12) })).resolves.toBeNull();
        expect(findFirst).toHaveBeenCalledWith({ where: { venueId: "venue", startDate: { lt: at(8, 12) }, endDate: { gt: at(8, 11) } } });
    });
});
