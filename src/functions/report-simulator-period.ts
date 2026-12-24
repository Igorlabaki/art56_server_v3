import { localDateParts } from "./local-date";
import { reportYearRange } from "./report-year-range";
import { proposalListRange, wallClockDateIsoFromDate } from "./wall-clock-datetime";

export const SIMULATOR_PERIODS = ["year", "month", "last12", "custom"] as const;
export type SimulatorPeriodKind = (typeof SIMULATOR_PERIODS)[number];

export const CUSTOM_PERIOD_MAX_MONTHS = 36;

const MONTH_LABELS = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
] as const;

export class SimulatorPeriodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimulatorPeriodError";
  }
}

export interface SimulatorPeriodInput {
  period: SimulatorPeriodKind;
  year?: number | null;
  month?: number | null;
  from?: string | null;
  to?: string | null;
  now?: Date;
  venueCreatedAt?: Date | null;
}

export interface SimulatorPeriod {
  kind: SimulatorPeriodKind;
  label: string;
  gte: Date;
  lt: Date;
  months: number;
  incomplete: boolean;
}

export interface SimulatorMonthSlot {
  year: number;
  month: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function utcDay(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function parseIsoDay(value: string | null | undefined, field: string): { year: number; month: number; day: number } {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new SimulatorPeriodError(`Informe ${field} no formato AAAA-MM-DD.`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = utcDay(year, month, day);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new SimulatorPeriodError(`Data inválida em ${field}.`);
  }
  return { year, month, day };
}

function inclusiveCivilMonths(
  from: { year: number; month: number },
  to: { year: number; month: number },
): number {
  return (to.year - from.year) * 12 + (to.month - from.month) + 1;
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export function simulatorMonthSlots(period: Pick<SimulatorPeriod, "gte" | "lt">): SimulatorMonthSlot[] {
  const slots: SimulatorMonthSlot[] = [];
  let year = period.gte.getUTCFullYear();
  let month = period.gte.getUTCMonth() + 1;
  const last = new Date(period.lt.getTime() - 1);
  const lastYear = last.getUTCFullYear();
  const lastMonth = last.getUTCMonth() + 1;
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    slots.push({ year, month });
    const next = addMonths(year, month, 1);
    year = next.year;
    month = next.month;
  }
  return slots;
}

function periodStillOpen(lt: Date, now: Date): boolean {
  const today = localDateParts(now);
  const todayStart = utcDay(today.year, today.month, today.day);
  return todayStart < lt;
}

function venueStartedAfter(gte: Date, venueCreatedAt?: Date | null): boolean {
  if (!venueCreatedAt) return false;
  const created = localDateParts(venueCreatedAt);
  return utcDay(created.year, created.month, created.day) > gte;
}

function withFlags(
  period: Omit<SimulatorPeriod, "incomplete">,
  now: Date,
  venueCreatedAt?: Date | null,
): SimulatorPeriod {
  return {
    ...period,
    incomplete: periodStillOpen(period.lt, now) || venueStartedAfter(period.gte, venueCreatedAt),
  };
}

export function resolveSimulatorPeriod(input: SimulatorPeriodInput): SimulatorPeriod {
  const now = input.now ?? new Date();

  if (input.period === "year") {
    if (input.year == null || !Number.isInteger(input.year)) {
      throw new SimulatorPeriodError("Informe o ano do recorte.");
    }
    const range = reportYearRange(input.year);
    return withFlags({
      kind: "year",
      label: String(input.year),
      gte: range.gte,
      lt: range.lt,
      months: 12,
    }, now, input.venueCreatedAt);
  }

  if (input.period === "month") {
    if (input.year == null || !Number.isInteger(input.year)) {
      throw new SimulatorPeriodError("Informe o ano do recorte.");
    }
    if (input.month == null || !Number.isInteger(input.month) || input.month < 1 || input.month > 12) {
      throw new SimulatorPeriodError("Informe o mês do recorte.");
    }
    const range = proposalListRange({ year: input.year, month: input.month });
    if (!range || range === "invalid-day") {
      throw new SimulatorPeriodError("Mês inválido.");
    }
    return withFlags({
      kind: "month",
      label: `${MONTH_LABELS[input.month - 1]} de ${input.year}`,
      gte: range.gte,
      lt: range.lt,
      months: 1,
    }, now, input.venueCreatedAt);
  }

  if (input.period === "last12") {
    const current = localDateParts(now);
    const start = addMonths(current.year, current.month, -11);
    const gte = utcDay(start.year, start.month, 1);
    const next = addMonths(current.year, current.month, 1);
    const lt = utcDay(next.year, next.month, 1);
    return withFlags({
      kind: "last12",
      label: "Últimos 12 meses",
      gte,
      lt,
      months: 12,
    }, now, input.venueCreatedAt);
  }

  if (input.period === "custom") {
    const from = parseIsoDay(input.from, "from");
    const to = parseIsoDay(input.to, "to");
    const gte = utcDay(from.year, from.month, from.day);
    const toDay = utcDay(to.year, to.month, to.day);
    if (gte > toDay) {
      throw new SimulatorPeriodError("O início do intervalo não pode ser depois do fim.");
    }
    const months = inclusiveCivilMonths(from, to);
    if (months > CUSTOM_PERIOD_MAX_MONTHS) {
      throw new SimulatorPeriodError("O intervalo personalizado não pode passar de 36 meses.");
    }
    const lt = utcDay(to.year, to.month, to.day + 1);
    return withFlags({
      kind: "custom",
      label: `${wallClockDateIsoFromDate(gte)} a ${input.to}`,
      gte,
      lt,
      months,
    }, now, input.venueCreatedAt);
  }

  throw new SimulatorPeriodError("Período inválido.");
}

export function formatSimulatorMonthKey(slot: SimulatorMonthSlot): string {
  return `${slot.year}-${pad2(slot.month)}`;
}
