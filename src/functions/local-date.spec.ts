import { describe, expect, it } from "vitest";
import { civilDayNumber, localDateParts, shiftCivilDay, zonedMidnight } from "./local-date";

describe("localDateParts", () => {
  it("usa a data civil de Sao Paulo, nao a de UTC", () => {
    expect(localDateParts(new Date("2025-12-31T23:30:00-03:00"))).toEqual({ year: 2025, month: 12, day: 31 });
    expect(localDateParts(new Date("2026-03-10T02:00:00Z"))).toEqual({ year: 2026, month: 3, day: 9 });
    expect(localDateParts(new Date("2026-03-10T03:00:00Z"))).toEqual({ year: 2026, month: 3, day: 10 });
  });

  it("aceita outro fuso", () => {
    expect(localDateParts(new Date("2026-03-10T02:00:00Z"), "UTC")).toEqual({ year: 2026, month: 3, day: 10 });
  });
});

describe("zonedMidnight", () => {
  it("abre o dia civil de Sao Paulo as 00:00, inclusive na virada UTC", () => {
    expect(zonedMidnight(2026, 12, 7).toISOString()).toBe("2026-12-07T03:00:00.000Z");
    expect(zonedMidnight(2026, 3, 1).toISOString()).toBe("2026-03-01T03:00:00.000Z");
    expect(zonedMidnight(2026, 1, 1).toISOString()).toBe("2026-01-01T03:00:00.000Z");
  });
});

describe("shiftCivilDay", () => {
  it("atravessa mes e ano", () => {
    expect(shiftCivilDay(2026, 3, 1, -1)).toEqual({ year: 2026, month: 2, day: 28 });
    expect(shiftCivilDay(2026, 1, 1, -1)).toEqual({ year: 2025, month: 12, day: 31 });
    expect(shiftCivilDay(2026, 12, 31, 1)).toEqual({ year: 2027, month: 1, day: 1 });
  });
});

describe("civilDayNumber", () => {
  it("conta dias civis sem horario de verao nem anos de 0 a 99", () => {
    expect(civilDayNumber({ year: 1970, month: 1, day: 1 })).toBe(0);
    expect(civilDayNumber({ year: 2026, month: 3, day: 1 }) - civilDayNumber({ year: 2026, month: 2, day: 28 })).toBe(1);
    expect(civilDayNumber({ year: 6, month: 1, day: 1 })).toBeLessThan(civilDayNumber({ year: 1900, month: 1, day: 1 }));
  });
});
