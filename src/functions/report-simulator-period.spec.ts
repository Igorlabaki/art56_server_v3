import { describe, expect, it } from "vitest";
import { resolveSimulatorPeriod, SimulatorPeriodError } from "./report-simulator-period";

const NOW = new Date("2026-12-23T15:00:00.000-03:00");

describe("resolveSimulatorPeriod", () => {
  it("abre o ano inteiro em wall-clock", () => {
    const period = resolveSimulatorPeriod({ period: "year", year: 2025, now: NOW });
    expect(period.gte.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(period.lt.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(period.months).toBe(12);
    expect(period.incomplete).toBe(false);
  });

  it("recorta março sem devolver o ano", () => {
    const period = resolveSimulatorPeriod({ period: "month", year: 2026, month: 3, now: NOW });
    expect(period.gte.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(period.lt.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    expect(period.months).toBe(1);
    expect(period.label).toBe("março de 2026");
    expect(period.incomplete).toBe(false);
  });

  it("monta os últimos 12 meses civis até o mês corrente, inclusive", () => {
    const period = resolveSimulatorPeriod({ period: "last12", now: NOW });
    expect(period.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(period.lt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(period.months).toBe(12);
    expect(period.incomplete).toBe(true);
  });

  it("aceita intervalo personalizado com o dia final inclusivo", () => {
    const period = resolveSimulatorPeriod({
      period: "custom",
      from: "2026-01-15",
      to: "2026-03-10",
      now: NOW,
    });
    expect(period.gte.toISOString()).toBe("2026-01-15T00:00:00.000Z");
    expect(period.lt.toISOString()).toBe("2026-03-11T00:00:00.000Z");
    expect(period.months).toBe(3);
    expect(period.incomplete).toBe(false);
  });

  it("recusa intervalo invertido", () => {
    expect(() => resolveSimulatorPeriod({
      period: "custom",
      from: "2026-03-10",
      to: "2026-01-15",
      now: NOW,
    })).toThrow(SimulatorPeriodError);
  });

  it("recusa intervalo personalizado acima de 36 meses", () => {
    expect(() => resolveSimulatorPeriod({
      period: "custom",
      from: "2023-01-01",
      to: "2026-01-01",
      now: NOW,
    })).toThrow("36 meses");
  });

  it("marca incompleto quando a casa nasceu depois do início do recorte", () => {
    const period = resolveSimulatorPeriod({
      period: "year",
      year: 2025,
      now: NOW,
      venueCreatedAt: new Date("2025-06-01T12:00:00.000-03:00"),
    });
    expect(period.incomplete).toBe(true);
  });
});
