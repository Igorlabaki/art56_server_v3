import { describe, expect, it } from "vitest";
import { HttpBadRequestError } from "../../../../errors/errors-type/htttp-bad-request-error";
import { HttpForbiddenError } from "../../../../errors/errors-type/http-forbidden-error";
import { HttpResourceNotFoundError } from "../../../../errors/errors-type/http-resource-not-found-error";
import { HttpTokenError } from "../../../../errors/errors-type/http-token-error";
import { venueRoutes } from "../../../../router/venue";
import { ReportAuthorizer } from "../report-authorizer";
import { GetSimulatorBaselineReportController } from "./controller-get-simulator-baseline-report";
import { getSimulatorBaselineReportFactory } from "./factory-get-simulator-baseline-report";
import { GetSimulatorBaselineReportUseCase } from "./use-case-get-simulator-baseline-report";

const venue = {
    id: "venue-a",
    organizationId: "org-1",
    maxGuest: 100,
    createdAt: new Date("2024-01-01T12:00:00.000Z"),
    pricingModel: "PER_DAY",
    minimumPrice: 0,
    pricePerPerson: null,
    pricePerDay: 2500,
    pricePerPersonDay: null,
    pricePerPersonHour: null,
};

function authorizer(options: { granted?: boolean; missing?: boolean } = {}) {
    return new ReportAuthorizer(
        { getById: async ({ venueId }: { venueId: string }) => (options.missing || venueId !== "venue-a" ? null : venue as never) },
        { getUserVenuePermission: async () => ({ permissions: options.granted === false ? "VIEW_VENUE_INFO" : "VIEW_VENUE_ANALYSIS" }) as never },
    );
}

function sources() {
    const calls: { method: string; venueId: string }[] = [];
    return {
        calls,
        proposals: {
            simulatorBaselineRows: async (venueId: string) => {
                calls.push({ method: "proposals", venueId });
                return [{ startDate: new Date("2026-03-08T10:00:00Z"), approved: true, totalAmount: 2000, basePrice: 1500 }];
            },
        },
        expenses: {
            simulatorExpenseRows: async (venueId: string) => {
                calls.push({ method: "expenses", venueId });
                return [];
            },
        },
        prices: {
            rentalCategories: async (venueId: string) => {
                calls.push({ method: "prices", venueId });
                return [{ name: "Eventos", rateCents: 250000, unit: "PER_DAY", weekdays: "1,2,3,4,5,6,7" }];
            },
        },
        permissions: (value: string) => ({
            getUserVenuePermission: async () => ({ permissions: value }) as never,
        }),
    };
}

describe("GET /venue/reports/simulator-baseline", () => {
    it("401 sem token no use case e na rota autenticada", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer(),
            data.permissions("VIEW_VENUE_ANALYSIS"),
        );
        await expect(useCase.execute(undefined, { venueId: "venue-a", period: "year", year: 2026 }))
            .rejects.toBeInstanceOf(HttpTokenError);
        expect(data.calls).toEqual([]);

        const stack = (venueRoutes as unknown as {
            stack: { match: (path: string) => boolean; route?: { path: string; methods: Record<string, boolean>; stack: { name: string }[] } }[];
        }).stack;
        const first = stack.find((layer) => layer.route?.methods.get && layer.match("/reports/simulator-baseline"));
        expect(first?.route?.path).toBe("/reports/simulator-baseline");
        expect(first?.route?.stack.map((layer) => layer.name)).toContain("ensureAuthenticate");
        expect(getSimulatorBaselineReportFactory()).toBeInstanceOf(GetSimulatorBaselineReportController);
    });

    it("403 sem VIEW_VENUE_ANALYSIS nao le agregado", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer({ granted: false }),
            data.permissions("VIEW_VENUE_INFO"),
        );
        await expect(useCase.execute("user-1", { venueId: "venue-a", period: "year", year: 2026 }))
            .rejects.toBeInstanceOf(HttpForbiddenError);
        expect(data.calls).toEqual([]);
    });

    it("404 de espaço inexistente", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer({ missing: true }),
            data.permissions("VIEW_VENUE_ANALYSIS"),
        );
        await expect(useCase.execute("user-1", { venueId: "venue-a", period: "year", year: 2026 }))
            .rejects.toBeInstanceOf(HttpResourceNotFoundError);
        expect(data.calls).toEqual([]);
    });

    it("400 de período inválido", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer(),
            data.permissions("VIEW_VENUE_ANALYSIS"),
        );
        await expect(useCase.execute("user-1", {
            venueId: "venue-a",
            period: "custom",
            from: "2026-03-10",
            to: "2026-01-15",
        })).rejects.toBeInstanceOf(HttpBadRequestError);
        expect(data.calls).toEqual([]);
    });

    it("isola o venueId autorizado", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer(),
            data.permissions("VIEW_VENUE_ANALYSIS,VIEW_VENUE_PRICES,VIEW_VENUE_INFO"),
        );
        await useCase.execute("user-1", { venueId: "venue-a", period: "year", year: 2026 });
        expect(data.calls.every((call) => call.venueId === "venue-a")).toBe(true);
        expect(data.calls.some((call) => call.venueId === "venue-b")).toBe(false);
    });

    it("omite prices sem VIEW_VENUE_PRICES", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer(),
            data.permissions("VIEW_VENUE_ANALYSIS"),
        );
        const response = await useCase.execute("user-1", { venueId: "venue-a", period: "year", year: 2026 });
        expect(response).toMatchObject({ success: true, message: "Sucesso", count: 1, type: "SimulatorBaseline" });
        expect(response.data.prices).toBeNull();
        expect(response.data.warnings).toContain("PRICES_OMITTED");
        expect(data.calls.some((call) => call.method === "prices")).toBe(false);
        expect(JSON.stringify(response)).not.toMatch(/proposalId|"id"|organizationId/);
    });

    it("devolve prices com VIEW_VENUE_PRICES", async () => {
        const data = sources();
        const useCase = new GetSimulatorBaselineReportUseCase(
            data.proposals,
            data.expenses,
            data.prices,
            authorizer(),
            data.permissions("VIEW_VENUE_ANALYSIS,VIEW_VENUE_PRICES,VIEW_VENUE_INFO"),
        );
        const response = await useCase.execute("user-1", { venueId: "venue-a", period: "month", year: 2026, month: 3 });
        expect(response.data.prices).toMatchObject({
            pricingModel: "PER_DAY",
            pricePerDay: 2500,
            rentalCategories: [{ name: "Eventos", rateCents: 250000, unit: "PER_DAY" }],
        });
        expect(response.data.prices.weekday).toEqual([
            { name: "Eventos", weekdays: "1,2,3,4,5,6,7", rateCents: 250000, unit: "PER_DAY" },
        ]);
        expect(response.data.warnings).not.toContain("PRICES_OMITTED");
    });
});
