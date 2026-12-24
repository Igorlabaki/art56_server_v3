import { describe, expect, it } from "vitest";
import { buildSimulatorBaseline, SimulatorExpenseRow, SimulatorProposalRow } from "./report-simulator-baseline";

const NOW = new Date("2026-12-23T15:00:00.000-03:00");

function proposal(partial: Partial<SimulatorProposalRow> & Pick<SimulatorProposalRow, "startDate">): SimulatorProposalRow {
  return {
    approved: false,
    totalAmount: 1000,
    basePrice: 800,
    ...partial,
  };
}

function expense(partial: Partial<SimulatorExpenseRow> = {}): SimulatorExpenseRow {
  return {
    type: "MONTHLY",
    amount: 100,
    recurring: true,
    paymentDate: null,
    ...partial,
  };
}

describe("buildSimulatorBaseline", () => {
  it("agrega o ano e deixa março de fora quando o recorte é março", () => {
    const rows = [
      proposal({ startDate: new Date("2026-03-08T10:00:00Z"), approved: true, totalAmount: 2000, basePrice: 1500 }),
      proposal({ startDate: new Date("2026-04-02T10:00:00Z"), approved: true, totalAmount: 9000, basePrice: 7000 }),
    ];

    const annual = buildSimulatorBaseline({
      period: "year",
      year: 2026,
      now: NOW,
      proposals: rows,
      expenses: [],
    });
    const march = buildSimulatorBaseline({
      period: "month",
      year: 2026,
      month: 3,
      now: NOW,
      proposals: rows,
      expenses: [],
    });

    expect(annual.history.proposals).toBe(2);
    expect(annual.history.closed).toBe(2);
    expect(march.history).toMatchObject({
      proposals: 1,
      closed: 1,
      conversion: 1,
      quoteTicket: 2000,
      closedTicket: 2000,
      contractedRevenue: 2000,
      rentalTicket: 1500,
    });
    expect(march.history.monthlyProposals).toEqual([1]);
    expect(march.period.kind).toBe("month");
  });

  it("devolve taxas nulas quando o denominador é zero", () => {
    const data = buildSimulatorBaseline({
      period: "month",
      year: 2026,
      month: 3,
      now: NOW,
      proposals: [],
      expenses: [],
    });
    expect(data.history.conversion).toBeNull();
    expect(data.history.closedTicket).toBeNull();
    expect(data.history.quoteTicket).toBeNull();
    expect(data.history.rentalTicket).toBeNull();
    expect(data.warnings).toEqual(expect.arrayContaining(["NO_HISTORY", "NO_EXPENSES"]));
  });

  it("calcula a locação média só com basePrice das aprovadas", () => {
    const data = buildSimulatorBaseline({
      period: "year",
      year: 2025,
      now: NOW,
      proposals: [
        proposal({ startDate: new Date("2025-02-01T10:00:00Z"), approved: true, totalAmount: 3000, basePrice: 1000 }),
        proposal({ startDate: new Date("2025-03-01T10:00:00Z"), approved: true, totalAmount: 5000, basePrice: 3000 }),
        proposal({ startDate: new Date("2025-04-01T10:00:00Z"), approved: false, totalAmount: 9000, basePrice: 8000 }),
      ],
      expenses: [],
    });
    expect(data.history.rentalTicket).toBe(2000);
    expect(data.history.closedTicket).toBe(4000);
    expect(data.history.quoteTicket).toBeCloseTo(17000 / 3);
  });

  it("soma recorrente mensal vezes os meses do recorte e esporádicas do intervalo", () => {
    const data = buildSimulatorBaseline({
      period: "month",
      year: 2026,
      month: 3,
      now: NOW,
      proposals: [proposal({ startDate: new Date("2026-03-08T10:00:00Z"), approved: true })],
      expenses: [
        expense({ type: "MONTHLY", amount: 200, recurring: true }),
        expense({ type: "ANNUAL", amount: 1200, recurring: true }),
        expense({ type: "SPORADIC", amount: 50, recurring: false, paymentDate: new Date("2026-03-20T00:00:00Z") }),
        expense({ type: "SPORADIC", amount: 80, recurring: false, paymentDate: new Date("2026-04-01T00:00:00Z") }),
      ],
    });
    expect(data.expenses.recurring).toBe(300);
    expect(data.expenses.sporadic).toBe(50);
    expect(data.expenses.total).toBe(350);
  });

  it("não devolve identificador no agregado", () => {
    const data = buildSimulatorBaseline({
      period: "last12",
      now: NOW,
      proposals: [proposal({ startDate: new Date("2026-06-01T10:00:00Z"), approved: true })],
      expenses: [],
      maxGuest: 120,
    });
    expect(data.capacity).toEqual({ maxGuest: 120 });
    expect(data.eventCapacity).toBeNull();
    expect(data.warnings).toContain("INCOMPLETE_PERIOD");
    expect(JSON.stringify(data)).not.toMatch(/proposalId|"id"|venueId/);
  });
});
