import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCommercialAnalysis, CommercialAnalysisRow } from "./report-commercial-analysis";
import { buildEventProfile } from "./report-event-profile";
import { buildSimulatorBaseline } from "./report-simulator-baseline";
import { buildAdsReport } from "./report-ads";
import { PrismaVenueRepository } from "../repositories/in-prisma/venue-in-prisma-repository";
import { GetVenueAnalysisByMonthUseCase } from "../use-cases/venue/get-analysis-by-month-venue/use-case-get-analysis-by-month-venue";

const rows: CommercialAnalysisRow[] = [100.125, 200.125].map((totalAmount, i) => ({
  totalAmount, basePrice: totalAmount, approved: true, guestNumber: i ? 0 : null,
  startDate: new Date(i ? "2026-12-31T23:59Z" : "2026-01-01T00:00Z"),
  endDate: new Date(i ? "2027-01-01T02:59Z" : "2026-01-01T03:00Z"),
  createdAt: new Date("2026-01-10T14:00Z"), eventCategory: null,
  type: "EVENT", trafficSource: "GOOGLE", discountAmount: 0, discountPercent: 0, proposalServices: [],
}));

describe("indicadores 3.0 por evento", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("agrega centavos nas telas, separa ausência de zero e permite reversão", () => {
    vi.stubEnv("EVENTHUB_INDICATOR_REPORTS", "3.0");
    const report = buildCommercialAnalysis(rows, [], 2026);
    expect(report.summary).toMatchObject({ contractedRevenue: 300.26, closedTicket: 150.13 });
    expect(buildEventProfile(rows, 2026, 100).guestBuckets).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "unknown", count: 1 }),
      expect.objectContaining({ key: "0-50", count: 1 }),
    ]));
    expect(buildSimulatorBaseline({ year: 2026, period: "year", proposals: rows, expenses: [],
      now: new Date("2026-12-31") }).history).toMatchObject({ contractedRevenue: 300.26, closedTicket: 150.13 });
    expect(buildAdsReport([], rows.map(row => ({ ...row, trafficSource: "GOOGLE" as const })), 2026).total.revenue).toBe(300.26);
    vi.stubEnv("EVENTHUB_INDICATOR_REPORTS", "2.0");
    expect(buildCommercialAnalysis(rows, [], 2026).summary.contractedRevenue).toBe(300.25);
  });

  it("mantém janeiro e dezembro civis e não duplica receita na agenda", async () => {
    vi.stubEnv("EVENTHUB_INDICATOR_REPORTS", "3.0");
    const event = { type: "EVENT", startDate: rows[0].startDate, proposal: rows[0] };
    const repo = new PrismaVenueRepository({
      venue: { findUnique: async () => ({ DateEvent: [event, event], proposals: rows }) },
      proposal: { findMany: async () => rows },
    } as never);
    const dashboard = await repo.getVenueAnalytics({venueId: "A", params:{year:"2026",month:"all"}});
    expect(dashboard?.monthlyRevenue).toBe(300.26);
    expect(dashboard?.proposalsInMonth).toBe(2);
    const december = await repo.getVenueAnalytics({venueId: "A", params:{year:"2026",month:"12"}});
    expect(december?.proposalsInMonth).toBe(1);
    expect(dashboard?.monthlyRevenueList?.[11].revenue).toBe(200.13);
    const monthly = new GetVenueAnalysisByMonthUseCase({getById:async()=>({})} as never,
      { analysisByMonth: async () => rows } as never);
    const result = await monthly.execute({venueId:"A", year:"2026"} as never);
    expect(result).toMatchObject({data:{approved:{total:300.26},analysisEventsByMonth:expect.arrayContaining([
      expect.objectContaining({month:"jan.",total:100.13}),expect.objectContaining({month:"dez.",total:200.13})
    ])}});
  });
});
