import { describe, expect, it } from "vitest";
import { buildVisitStudy, VisitStudyInput } from "./report-visit-study";

function study(patch: Partial<VisitStudyInput> = {}) {
  return buildVisitStudy({
    year: 2026,
    now: new Date("2026-06-15T15:00:00Z"),
    visits: [],
    proposals: [],
    closings: [],
    comparison: [],
    ...patch,
  });
}

describe("estudo de visitas", () => {
  it("deixa visita futura fora da taxa e no volume de futuras", () => {
    const data = study({
      visits: [{ proposalId: "p1", startDate: new Date("2026-06-20T15:00:00Z") }],
      proposals: [{ id: "p1", approved: true }],
    });
    expect(data.visits).toEqual({ held: 0, upcoming: 1, unlinked: 0 });
    expect(data.conversion).toMatchObject({ considered: 0, approved: 0, rate: null });
  });

  it("conta visita sem orcamento so no grupo sem orcamento", () => {
    const data = study({
      visits: [{ proposalId: null, startDate: new Date("2026-06-20T15:00:00Z") }],
    });
    expect(data.visits).toEqual({ held: 0, upcoming: 0, unlinked: 1 });
    expect(data.conversion.considered).toBe(0);
  });

  it("conta duas visitas do mesmo orcamento uma vez e devolve a taxa em fracao", () => {
    const data = study({
      visits: [
        { proposalId: "p1", startDate: new Date("2026-06-02T11:00:00Z") },
        { proposalId: "p1", startDate: new Date("2026-06-10T11:00:00Z") },
        { proposalId: "p2", startDate: new Date("2026-05-01T11:00:00Z") },
      ],
      proposals: [
        { id: "p1", approved: true },
        { id: "p2", approved: false },
      ],
    });
    expect(data.visits.held).toBe(3);
    expect(data.conversion).toMatchObject({ considered: 2, approved: 1, rate: 0.5, closedBeforeVisit: 0 });
    expect(JSON.stringify(data)).not.toContain("p1");
  });

  it("poe fechamento anterior em closedBeforeVisit e fora da mediana", () => {
    const data = study({
      visits: [{ proposalId: "p1", startDate: new Date("2026-06-10T15:00:00Z") }],
      proposals: [{ id: "p1", approved: true }],
      closings: [{ proposalId: "p1", type: "EVENT", createdAt: new Date("2026-06-10T12:00:00Z") }],
    });
    expect(data.conversion).toMatchObject({ considered: 1, approved: 1, rate: 1, closedBeforeVisit: 1 });
    expect(data.medianDays).toBeNull();
  });

  it("mede os dias civis so quando o fechamento e posterior a visita", () => {
    const data = study({
      visits: [{ proposalId: "p1", startDate: new Date("2026-06-01T10:00:00Z") }],
      proposals: [{ id: "p1", approved: true }],
      closings: [
        { proposalId: "p1", type: "PROPOSAL", createdAt: new Date("2026-05-01T15:00:00Z") },
        { proposalId: "p1", type: "EVENT", createdAt: new Date("2026-06-04T15:00:00Z") },
      ],
    });
    expect(data.conversion.closedBeforeVisit).toBe(0);
    expect(data.medianDays).toBe(3);
  });

  it("na comparacao, visita fora do ano ainda conta como com visita", () => {
    const data = study({
      visits: [{ proposalId: "old", startDate: new Date("2025-12-20T15:00:00Z") }],
      proposals: [{ id: "old", approved: true }],
      comparison: [
        { id: "com", approved: true, hasVisit: true },
        { id: "sem", approved: false, hasVisit: false },
      ],
    });
    expect(data.conversion.considered).toBe(0);
    expect(data.comparison.withVisit).toEqual({ total: 1, approved: 1, rate: 1 });
    expect(data.comparison.withoutVisit).toEqual({ total: 1, approved: 0, rate: 0 });
  });

  it("devolve rate null quando o denominador e zero", () => {
    const data = study();
    expect(data.conversion.rate).toBeNull();
    expect(data.comparison.withVisit.rate).toBeNull();
    expect(data.comparison.withoutVisit.rate).toBeNull();
    expect(data.medianDays).toBeNull();
    expect(data.visits).toEqual({ held: 0, upcoming: 0, unlinked: 0 });
  });

  it("corta pelo relogio de Sao Paulo e nao pelo instante UTC", () => {
    const data = study({
      now: new Date("2026-06-01T23:00:00Z"),
      visits: [{ proposalId: "p1", startDate: new Date("2026-06-01T22:30:00Z") }],
      proposals: [{ id: "p1", approved: true }],
    });
    expect(data.visits).toEqual({ held: 0, upcoming: 1, unlinked: 0 });
    expect(data.conversion).toMatchObject({ considered: 0, rate: null });
  });
});
