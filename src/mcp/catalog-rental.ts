import {
  adjustVenueUnitPrice,
  catalogUnitPrice,
  effectivePricingModel,
  VenueForAmounts,
} from "../functions/proposal-amounts";
import { rentalUnitAdjustments } from "../use-cases/proposal/rental-pricing";
import { resolveMinimumPrice } from "../functions/resolve-minimum-price";
import { isWallClockDayInRange } from "../functions/wall-clock-datetime";
import { DB, Session, bounded, ensure } from "./policy";

const money = (n: number | null) => (n !== null && n > 0 && Number.isSafeInteger(n) ? n : null);
const cents = (n: number | null) => money(Math.round((n ?? 0) * 100));
const annual = (value: string | null) => {
  if (!value || !/^\d{1,2}\/\d{1,2}$/.test(value)) return false;
  const [d, m] = value.split("/").map(Number);
  const check = new Date(Date.UTC(2000, m - 1, d));
  return check.getUTCDate() === d && check.getUTCMonth() === m - 1;
};
const weekdays = /^(?:all|sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i;

async function linkedPrice(db: DB, venue: VenueForAmounts, date: Date) {
  let uncertain = false,
    tolerance = 0;
  const venueId = venue.id;
  const adjusted = await adjustVenueUnitPrice(venue, date, {
    proposalRepository: {
      monthlyRevenueAnalysis: async ({ year, month }) => {
        const agg = await db.proposal.aggregate({
          where: {
            venueId,
            approved: true,
            startDate: { gte: new Date(year, month - 1, 1), lt: new Date(year, month, 1) },
          },
          _sum: { totalAmount: true },
          _count: true,
          _min: { totalAmount: true },
          _max: { totalAmount: true },
        });
        const value = agg._sum.totalAmount ?? 0;
        // A different summation order must not select a different pricing band.
        const max = Math.max(Math.abs(agg._min.totalAmount ?? 0), Math.abs(agg._max.totalAmount ?? 0));
        tolerance = agg._count > 1 ? 4 * Number.EPSILON * agg._count ** 2 * max : 0;
        uncertain = !Number.isFinite(value) || (tolerance > 0 && Math.abs(value) <= tolerance);
        return value;
      },
    },
    goalRepository: {
      findByVenueAndRevenue: async ({ targetMonth, monthlyRevenue }) => {
        const goals = bounded(await db.goal.findMany({ where: { venueId }, take: 1000 }));
        const matches = goals.filter((g) => {
          if (!g.months.split(",").includes(targetMonth)) return false;
          const max = g.maxValue ?? Infinity;
          if (tolerance > 0 && [g.minValue, max].some((n) => Math.abs(n - monthlyRevenue) <= tolerance))
            uncertain = true;
          return monthlyRevenue >= g.minValue && monthlyRevenue <= max;
        });
        if (matches.length > 1) uncertain = true;
        return matches[0] ?? null;
      },
    },
  });
  return !adjusted || uncertain
    ? null
    : {
        unit: effectivePricingModel(venue, adjusted.hasMonthlyRevenue),
        value: cents(adjusted.unitPrice),
      };
}

export async function rentalRows(
  db: DB,
  s: Session,
  day: string | undefined,
  choose: <T extends { id: string }>(items: T[]) => T[],
  sanitize: (value: string | null, max?: number) => string | null,
) {
  const venueId = s.venueId,
    orderBy = { id: "asc" as const },
    take = 1000;
  const v = await db.venue.findFirst({
    where: { id: venueId, organizationId: s.organizationId },
    select: {
      id: true,
      legacyRentalCategoryId: true,
      pricingModel: true,
      minimumPrice: true,
      pricePerPerson: true,
      pricePerDay: true,
      pricePerPersonHour: true,
      pricePerPersonDay: true,
      hasOvernightStay: true,
      minimumNights: true,
      rentalCategoriesPublicEnabled: true,
    },
  });
  ensure(v, "NO_COVERAGE");
  const all = bounded(
    await db.venueRentalCategory.findMany({
      where: { venueId, archivedAt: null },
      orderBy,
      take,
      select: {
        id: true,
        name: true,
        proposalType: true,
        unit: true,
        rateCents: true,
        stay: true,
        minimumCents: true,
        minimumMinutes: true,
        publicEnabled: true,
        weekdays: true,
      },
    }),
  );
  const selected = choose(all);
  const missingLink = !all.some((c) => c.id === v.legacyRentalCategoryId);
  const rows: { id: string; fields: object }[] = [];
  let incompleteRules = false;
  if (!selected.length) return { rows, missingLink, incompleteRules };
  const where = {
    venueId,
    OR: [
      {
        rentalCategoryId: { in: selected.filter((c) => c.id !== v.legacyRentalCategoryId).map((c) => c.id) },
      },
      ...(selected.some((c) => c.id === v.legacyRentalCategoryId) ? [{ rentalCategoryId: null }] : []),
    ],
  };
  const fees = bounded(await db.seasonalFee.findMany({ where, orderBy, take }));
  const periods = bounded(
    await db.minimumPricePeriod.findMany({
      where,
      orderBy,
      take,
      select: { startDay: true, endDay: true, price: true, rentalCategoryId: true },
    }),
  );
  const date = day ? new Date(day + "T00:00:00Z") : null;
  for (const c of selected) {
    const linked = c.id === v.legacyRentalCategoryId,
      key = linked ? null : c.id;
    const unit = linked ? v.pricingModel : c.unit,
      stay = linked ? v.hasOvernightStay : c.stay;
    const rateCents = unit === "TIERED" ? null : linked ? cents(catalogUnitPrice(v)) : money(c.rateCents);
    const minimumCents = linked ? cents(v.minimumPrice) : money(c.minimumCents);
    const days = /^[0-6](,[0-6])*$/.test(c.weekdays) ? [...new Set(c.weekdays.split(",").map(Number))] : [];
    const dayStatus = !date
      ? "not_requested"
      : !days.length
        ? "unknown"
        : days.includes(date.getUTCDay())
          ? "allowed"
          : "excluded";
    const localFees = fees.filter((f) => f.rentalCategoryId === key);
    const floors = periods.filter((f) => f.rentalCategoryId === key);
    const validFloors = floors.filter(
      (p) => annual(p.startDay) && annual(p.endDay) && cents(p.price) !== null,
    );
    const validFees = localFees.filter((f) => {
      const range = annual(f.startDay) && annual(f.endDay);
      const list = f.affectedDays?.trim() ? f.affectedDays.split(",").map((d) => d.trim()) : undefined;
      return (
        (range || (!f.startDay && !f.endDay)) &&
        (range || !!list) &&
        (!list || list.every((d) => weekdays.test(d))) &&
        f.fee >= 0
      );
    });
    const rules = [
      ...validFees
        .filter((f) => !date || rentalUnitAdjustments([f], date).adjustments.length)
        .map((f) => ({
          kind: f.type,
          from: f.startDay,
          to: f.endDay,
          days: f.affectedDays,
          percent: f.fee,
          minimumCents: null,
        })),
      ...validFloors
        .filter((p) => !date || isWallClockDayInRange(date, p.startDay, p.endDay))
        .map((p) => ({
          kind: "MINIMUM",
          from: p.startDay,
          to: p.endDay,
          days: null,
          percent: null,
          minimumCents: cents(p.price),
        })),
    ];
    const completeRules = validFees.length === localFees.length && validFloors.length === floors.length;
    if (!completeRules) incompleteRules = true;
    const dateMinimumCents =
      date && dayStatus === "allowed" && completeRules
        ? cents(
            resolveMinimumPrice({
              minimumPrice: (minimumCents ?? 0) / 100,
              periods: floors,
              startDate: date,
            }),
          )
        : null;
    let price = null;
    if (date && dayStatus === "allowed" && rateCents && completeRules) {
      price = linked
        ? await linkedPrice(db, { ...v, seasonalFee: localFees }, date)
        : {
            unit,
            value: money(Math.round((rateCents * rentalUnitAdjustments(localFees, date).percent) / 100)),
          };
    }
    rows.push({
      id: c.id,
      fields: {
        name: sanitize(c.name, 80),
        proposalType: c.proposalType,
        source: linked ? "venue" : "category",
        unit,
        rateCents,
        stay,
        weekdays: days.map((n) => n || 7).sort((a, b) => a - b),
        minimumMinutes: c.minimumMinutes,
        minimumNights: stay ? (v.minimumNights ?? 1) : null,
        minimumCents,
        dateMinimumCents,
        publicEnabled: v.rentalCategoriesPublicEnabled && c.publicEnabled,
        rules,
        completeRules,
        dayStatus,
        effectiveStatus: !date
          ? "not_requested"
          : dayStatus === "excluded"
            ? "ineligible"
            : price?.value
              ? "available"
              : "unavailable",
        effectiveUnit: price?.value ? price.unit : null,
        effectiveUnitCents: price?.value ?? null,
      },
    });
  }
  return { rows, missingLink, incompleteRules };
}
