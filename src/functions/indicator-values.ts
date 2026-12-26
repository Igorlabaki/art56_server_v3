import { Prisma } from "@prisma/client";

// Keep the visible reports on their existing calculation until impact sign-off.
export const useIndicatorReports = () => process.env.EVENTHUB_INDICATOR_REPORTS === "3.0";

export function checked(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid indicator amount");
  return value;
}

export function asCents(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("Invalid indicator amount");
  return checked(new Prisma.Decimal(String(value)).mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber());
}

export function meanCents(total: number, count: number) {
  if (!count) return null;
  const quotient = Math.floor(checked(total) / checked(count));
  return quotient + (total % count >= Math.ceil(count / 2) ? 1 : 0);
}

export function totalCents<T>(rows: readonly T[], select: (row: T) => number) {
  return rows.reduce((acc, row) => checked(acc + asCents(select(row))), 0);
}

export function priceEdges(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return [];
  return [...new Set([sorted[0], ...[1, 2, 3, 4].map(i => sorted[Math.ceil(i * sorted.length / 4) - 1])])];
}

export function guestRange(n: number | null) {
  return n == null ? "unknown" : n <= 50 ? "0-50" : n <= 100 ? "51-100" : n <= 150 ? "101-150" : "151+";
}

export function contractedFor(rows: { startDate: Date; totalAmount: number }[], from: Date, to: Date) {
  return totalCents(rows.filter(r => r.startDate >= from && r.startDate < to), r => r.totalAmount) / 100;
}

// Accumulators use integer cents in v3. Only the API boundary returns BRL.
export function addReportMoney(total: number, value: number) {
  return useIndicatorReports() ? checked(total + asCents(value)) : total + value;
}

export function reportBRL(total: number) {
  return useIndicatorReports() ? checked(total) / 100 : total;
}

export function reportTicket(total: number, count: number) {
  if (!count) return null;
  return useIndicatorReports() ? meanCents(total, count)! / 100 : total / count;
}
