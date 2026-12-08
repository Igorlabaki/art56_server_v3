export const REPORT_TIME_ZONE = "America/Sao_Paulo";

const DAY_MS = 24 * 60 * 60 * 1000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Data civil de um instante real (ex.: `createdAt`) no fuso informado. */
export function localDateParts(date: Date, timeZone: string = REPORT_TIME_ZONE): { year: number; month: number; day: number } {
  const parts = formatterFor(timeZone).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value("year"), month: value("month"), day: value("day") };
}

/** Numero do dia civil contado desde 1970-01-01; `setUTCFullYear` preserva anos de 0 a 99. */
export function civilDayNumber(parts: { year: number; month: number; day: number }): number {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  return Math.floor(date.getTime() / DAY_MS);
}

function zoneOffsetMs(at: Date, timeZone: string): number {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(formatted.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour") % 24, pick("minute"), pick("second"));
  return asUtc - at.getTime();
}

/** 00:00 do dia civil no fuso, como instante UTC. */
export function zonedMidnight(year: number, month: number, day: number, timeZone: string = REPORT_TIME_ZONE): Date {
  const guess = new Date(Date.UTC(year, month - 1, day));
  const offset = zoneOffsetMs(guess, timeZone);
  const instant = new Date(guess.getTime() - offset);
  const correction = zoneOffsetMs(instant, timeZone) - offset;
  return correction === 0 ? instant : new Date(instant.getTime() - correction);
}

export function shiftCivilDay(year: number, month: number, day: number, deltaDays: number): { year: number; month: number; day: number } {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day + deltaDays);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}
