import { describe, expect, it } from "vitest";
import { HttpForbiddenError } from "../../../../errors/errors-type/http-forbidden-error";
import { reportPeriodRange, reportYearRange } from "../../../../functions/report-year-range";
import { VisitStudyVisitRow } from "../../../../repositories/interface/data-event-repository-interface";
import { VisitStudyComparisonRow, VisitStudyLinkedRow } from "../../../../repositories/interface/proposal-repository-interface";
import { ReportAuthorizer } from "../report-authorizer";
import { GetVisitStudyReportUseCase } from "./use-case-get-visit-study-report";

const venue = { id: "venue-a", organizationId: "org-1" };

function authorizer(granted: boolean) {
    return new ReportAuthorizer(
        { getById: async () => venue as never },
        { getUserVenuePermission: async () => ({ permissions: granted ? "VIEW_VENUE_ANALYSIS" : "VIEW_VENUE_INFO" }) as never },
    );
}

function fakes() {
    const calls: { method: string; arg: unknown }[] = [];
    const visits: VisitStudyVisitRow[] = [
        { proposalId: "prop-secret", startDate: new Date("2026-03-02T15:00:00Z") },
    ];
    const linked: VisitStudyLinkedRow[] = [
        { id: "prop-secret", approved: true, closings: [{ type: "EVENT", createdAt: new Date("2026-03-05T18:00:00Z") }] },
    ];
    const comparison: VisitStudyComparisonRow[] = [
        { id: "prop-secret", approved: true, hasVisit: true },
    ];
    return {
        calls,
        dateEvents: {
            visitStudyVisits: async (arg: unknown) => {
                calls.push({ method: "visitStudyVisits", arg });
                return visits;
            },
        },
        proposals: {
            visitStudyLinked: async (arg: unknown) => {
                calls.push({ method: "visitStudyLinked", arg });
                return linked;
            },
            visitStudyComparison: async (arg: unknown) => {
                calls.push({ method: "visitStudyComparison", arg });
                return comparison;
            },
        },
    };
}

describe("estudo de visitas no relatorio", () => {
    it("nao le o banco sem permissao", async () => {
        const store = fakes();
        await expect(new GetVisitStudyReportUseCase(store.dateEvents, store.proposals, authorizer(false))
            .execute("user-1", { venueId: "venue-a", year: 2026 }))
            .rejects.toBeInstanceOf(HttpForbiddenError);
        expect(store.calls).toEqual([]);
    });

    it("devolve o estudo do ano inteiro e ignora categoria", async () => {
        const store = fakes();
        const response = await new GetVisitStudyReportUseCase(
            store.dateEvents,
            store.proposals,
            authorizer(true),
            () => new Date("2026-06-15T15:00:00Z"),
        ).execute("user-1", { venueId: "venue-a", year: 2026, eventCategory: "WEDDING" });

        const range = reportYearRange(2026);
        expect(store.calls).toEqual([
            { method: "visitStudyVisits", arg: { venueId: "venue-a", range } },
            { method: "visitStudyLinked", arg: { venueId: "venue-a", proposalIds: ["prop-secret"] } },
            { method: "visitStudyComparison", arg: { venueId: "venue-a", range } },
        ]);
        expect(response).toMatchObject({ success: true, message: "Sucesso", count: 1, type: "VisitStudyReport" });
        expect(response.data.year).toBe(2026);
        expect(response.data.conversion.rate).toBe(1);
        expect(response.data.medianDays).toBe(3);
        expect(JSON.stringify(response)).not.toContain("prop-secret");
    });

    it("marco corta a visita de janeiro e deixa a de marco", async () => {
        const store = fakes();
        store.dateEvents.visitStudyVisits = async (arg: unknown) => {
            store.calls.push({ method: "visitStudyVisits", arg });
            return [
                { proposalId: "prop-secret", startDate: new Date("2026-03-02T15:00:00Z") },
                { proposalId: "prop-jan", startDate: new Date("2026-01-10T15:00:00Z") },
            ];
        };
        const response = await new GetVisitStudyReportUseCase(
            store.dateEvents,
            store.proposals,
            authorizer(true),
            () => new Date("2026-06-15T15:00:00Z"),
        ).execute("user-1", { venueId: "venue-a", year: 2026, month: 3 });

        expect(store.calls[0]).toEqual({
            method: "visitStudyVisits",
            arg: { venueId: "venue-a", range: reportPeriodRange(2026, 3) },
        });
        expect(response.data.visits.held).toBe(1);
        expect(response.data.conversion.considered).toBe(1);
    });
});
