import { yearStart } from "./monthly-average-by-years";
import { proposalListRange } from "./wall-clock-datetime";

/** Ano inteiro em wall-clock: de 1/1 do ano ate antes de 1/1 do ano seguinte. */
export function reportYearRange(year?: number | null): { gte: Date; lt: Date } {
  const value = year || new Date().getFullYear();
  return { gte: yearStart(value), lt: yearStart(value + 1) };
}

/** Ano inteiro, ou o mes 1–12 no mesmo corte da ocupacao. */
export function reportPeriodRange(year: number, month?: number): { gte: Date; lt: Date } {
  if (month === undefined) return reportYearRange(year);
  const range = proposalListRange({ year, month });
  if (!range || range === "invalid-day") {
    throw new Error(`Mes invalido: ${month}`);
  }
  return range;
}
