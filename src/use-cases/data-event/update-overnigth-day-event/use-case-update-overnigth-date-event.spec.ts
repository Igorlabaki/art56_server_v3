import { describe, expect, it, vi } from "vitest";
import { UpdateOvernigthDateEventUseCase } from "./use-case-update-overnigth-date-event";

describe("UpdateOvernigthDateEventUseCase", () => {
    it.each(["11/12/2026", "2026-12-10"])("mantém o término correto com endDay=%s", async (endDay) => {
        const checkAvailability = vi.fn().mockResolvedValue(null);
        const update = vi.fn().mockResolvedValue({ id: "event-1", type: "VISIT", venueId: "venue-1" });
        const useCase = new UpdateOvernigthDateEventUseCase(
            { create: vi.fn() } as ConstructorParameters<typeof UpdateOvernigthDateEventUseCase>[0],
            { checkAvailability, update } as ConstructorParameters<typeof UpdateOvernigthDateEventUseCase>[1],
            { create: vi.fn() } as ConstructorParameters<typeof UpdateOvernigthDateEventUseCase>[2],
        );

        await useCase.execute({
            userId: "user-1",
            username: "Equipe",
            venueId: "venue-1",
            dateEventId: "event-1",
            proposalId: "proposal-1",
            data: {
                title: "Visita",
                type: "VISIT",
                startDay: "2026-12-10",
                startHour: "22:15",
                endDay,
                endHour: "01:45",
            },
        });

        const startDate = new Date("2026-12-10T22:15:00.000Z");
        const endDate = new Date("2026-12-11T01:45:00.000Z");
        expect(checkAvailability).toHaveBeenCalledWith({ venueId: "venue-1", dataeEventId: "event-1", startDate, endDate });
        expect(update).toHaveBeenCalledWith({ dateEventId: "event-1", data: { title: "Visita", type: "VISIT", startDate, endDate } });
    });
});
