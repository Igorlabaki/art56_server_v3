import { addReportMoney, asCents, guestRange, priceEdges, reportBRL as money, reportTicket as meanMoney, useIndicatorReports } from "./indicator-values";
import { EVENT_CATEGORIES, EventCategory } from "./event-category";
import { civilDayNumber, localDateParts, REPORT_TIME_ZONE } from "./local-date";
import { GUEST_BUCKETS, GuestBucketKey } from "./report-event-profile";
import { LEAD_TIME_BUCKETS, LeadTimeBucketKey } from "./report-lead-time";
import { reportYearRange } from "./report-year-range";
import { isGuestRequiredService } from "./required-service-backfill";
import { proposalListRange } from "./wall-clock-datetime";

export const COMMERCIAL_DIMENSIONS = [
  "category",
  "channel",
  "weekday",
  "guests",
  "price",
  "leadTime",
  "discount",
  "duration",
  "services",
] as const;

export type CommercialDimension = (typeof COMMERCIAL_DIMENSIONS)[number];

const CATEGORY_LABELS: Record<EventCategory, string> = {
  CORPORATE: "Empresarial / confraternização",
  BIRTHDAY: "Aniversário",
  BACHELOR_PARTY: "Despedida de solteiro",
  WEDDING: "Casamento",
  COFFEE_BREAK: "Coffee break",
  OTHER: "Outro",
};

const CHANNELS = [
  { key: "INSTAGRAM", label: "Instagram" },
  { key: "FACEBOOK", label: "Facebook" },
  { key: "TIKTOK", label: "TikTok" },
  { key: "GOOGLE", label: "Google" },
  { key: "AIRBNB", label: "Airbnb" },
  { key: "FRIEND", label: "Amigos" },
  { key: "SELLER", label: "Vendedor" },
  { key: "CHATGPT", label: "ChatGPT" },
  { key: "OTHER", label: "Outros" },
] as const;

const WEEKDAYS = [
  { key: "1", label: "Segunda", utcDay: 1 },
  { key: "2", label: "Terça", utcDay: 2 },
  { key: "3", label: "Quarta", utcDay: 3 },
  { key: "4", label: "Quinta", utcDay: 4 },
  { key: "5", label: "Sexta", utcDay: 5 },
  { key: "6", label: "Sábado", utcDay: 6 },
  { key: "7", label: "Domingo", utcDay: 0 },
] as const;

const GUEST_LABELS: Record<GuestBucketKey, string> = {
  "0-50": "até 50",
  "51-100": "51–100",
  "101-150": "101–150",
  "151+": "151 ou mais",
};

const LEAD_TIME_LABELS: Record<LeadTimeBucketKey, string> = {
  "0-7": "0–7 dias",
  "8-30": "8–30 dias",
  "31-90": "31–90 dias",
  "90+": "mais de 90 dias",
};

const DISCOUNT_BUCKETS = [
  { key: "0", label: "Sem desconto", min: 0, max: 0 },
  { key: "0-5", label: "até 5%", min: 0, max: 5 },
  { key: "5-10", label: "5–10%", min: 5, max: 10 },
  { key: "10-20", label: "10–20%", min: 10, max: 20 },
  { key: "20+", label: "acima de 20%", min: 20, max: null },
] as const;

const DURATION_BUCKETS = [
  { key: "0-4", label: "até 4 h", min: 0, max: 4 },
  { key: "4-6", label: "4–6 h", min: 4, max: 6 },
  { key: "6-8", label: "6–8 h", min: 6, max: 8 },
  { key: "8+", label: "mais de 8 h", min: 8, max: null },
] as const;

export interface CommercialServiceLine {
  serviceId: string;
  name: string;
  amount: number | null;
  rpaRequired: boolean;
  rpaMinPeople: number | null;
}

export interface CommercialAnalysisRow {
  startDate: Date;
  endDate: Date;
  createdAt: Date;
  approved: boolean | null;
  totalAmount: number;
  basePrice: number;
  guestNumber: number | null;
  eventCategory: string | null;
  trafficSource: string;
  discountPercent: number;
  discountAmount: number;
  type: string;
  proposalServices: CommercialServiceLine[];
}

export interface CommercialSegment {
  key: string;
  label: string;
  proposals: number;
  proposalShare: number | null;
  closed: number;
  conversion: number | null;
  quoteTicket: number | null;
  closedTicket: number | null;
  contractedRevenue: number;
  revenueShare: number | null;
  discountAmount?: number;
  adhesion?: number | null;
  serviceRevenue?: number | null;
  required?: boolean;
  avgHours?: number | null;
  revenuePerHour?: number | null;
  rentalPerHour?: number | null;
}

export interface CommercialSummary {
  proposals: number;
  closed: number;
  conversion: number | null;
  quoteTicket: number | null;
  closedTicket: number | null;
  contractedRevenue: number;
}

export interface CommercialAnalysisData {
  year: number;
  month: number | null;
  population: "startDate";
  leadTimePopulation: "createdAt";
  summary: CommercialSummary & { previous: CommercialSummary | null };
  capacity: { maxGuest: number } | null;
  leadTimeExcluded: number;
  discountNote: string;
  dimensions: Record<CommercialDimension, CommercialSegment[]>;
}

interface Period {
  year: number;
  month: number | null;
  gte: Date;
  lt: Date;
}

interface Acc {
  proposals: number;
  quoteSum: number;
  closed: number;
  closedSum: number;
  hours: number;
  hoursCount: number;
  rentalSum: number;
  serviceRevenue: number;
  serviceRevenueKnown: boolean;
  discountAmount: number;
}

function emptyAcc(): Acc {
  return {
    proposals: 0,
    quoteSum: 0,
    closed: 0,
    closedSum: 0,
    hours: 0,
    hoursCount: 0,
    rentalSum: 0,
    serviceRevenue: 0,
    serviceRevenueKnown: false,
    discountAmount: 0,
  };
}

function rate(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return part / whole;
}

function ticket(sum: number, count: number): number | null {
  if (count <= 0) return null;
  return sum / count;
}

function inRange(date: Date, period: Period): boolean {
  return date >= period.gte && date < period.lt;
}

export function commercialPeriod(year: number, month?: number | null): Period {
  if (month == null) {
    return { year, month: null, ...reportYearRange(year) };
  }
  const range = proposalListRange({ year, month });
  if (!range || range === "invalid-day") {
    throw new Error(`Mes invalido: ${month}`);
  }
  return { year, month, ...range };
}

function addRow(acc: Acc, row: CommercialAnalysisRow) {
  acc.proposals += 1;
  acc.quoteSum = addReportMoney(acc.quoteSum, row.totalAmount);
  acc.discountAmount = addReportMoney(acc.discountAmount, row.discountAmount);
  if (row.approved) {
    acc.closed += 1;
    acc.closedSum = addReportMoney(acc.closedSum, row.totalAmount);
  }
}

function toSegment(
  key: string,
  label: string,
  acc: Acc,
  totals: { proposals: number; contractedRevenue: number },
  extra: Partial<CommercialSegment> = {},
): CommercialSegment {
  return {
    key,
    label,
    proposals: acc.proposals,
    proposalShare: rate(acc.proposals, totals.proposals),
    closed: acc.closed,
    conversion: rate(acc.closed, acc.proposals),
    quoteTicket: meanMoney(acc.quoteSum, acc.proposals),
    closedTicket: meanMoney(acc.closedSum, acc.closed),
    contractedRevenue: money(acc.closedSum),
    revenueShare: rate(money(acc.closedSum), totals.contractedRevenue),
    ...extra,
  };
}

function summarize(rows: CommercialAnalysisRow[]): CommercialSummary {
  const acc = emptyAcc();
  rows.forEach((row) => addRow(acc, row));
  return {
    proposals: acc.proposals,
    closed: acc.closed,
    conversion: rate(acc.closed, acc.proposals),
    quoteTicket: meanMoney(acc.quoteSum, acc.proposals),
    closedTicket: meanMoney(acc.closedSum, acc.closed),
    contractedRevenue: money(acc.closedSum),
  };
}

function startDateRows(rows: CommercialAnalysisRow[], period: Period): CommercialAnalysisRow[] {
  return rows.filter((row) => inRange(row.startDate, period));
}

function categoryKey(value: string | null): string {
  if (value === null) return "NONE";
  return (EVENT_CATEGORIES as readonly string[]).includes(value) ? value : "OTHER";
}

function weekdayKey(startDate: Date): string {
  const utcDay = startDate.getUTCDay();
  return utcDay === 0 ? "7" : String(utcDay);
}

function guestBucket(guestNumber: number | null): GuestBucketKey {
  const guest = Math.max(guestNumber ?? 0, 0);
  return GUEST_BUCKETS.find((bucket) => bucket.max === null || guest <= bucket.max)!.key;
}

function groupBy(
  rows: CommercialAnalysisRow[],
  slots: { key: string; label: string }[],
  keyOf: (row: CommercialAnalysisRow) => string,
): CommercialSegment[] {
  const totals = summarize(rows);
  const map = new Map(slots.map((slot) => [slot.key, emptyAcc()]));
  for (const row of rows) {
    const key = keyOf(row);
    const acc = map.get(key) ?? emptyAcc();
    addRow(acc, row);
    map.set(key, acc);
  }
  return slots
    .map((slot) => toSegment(slot.key, slot.label, map.get(slot.key) ?? emptyAcc(), totals))
    .filter((segment) => segment.proposals > 0);
}

function moneyLabel(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function priceBuckets(rows: CommercialAnalysisRow[]): { key: string; label: string; min: number; max: number | null }[] {
  const unique = useIndicatorReports()
    ? priceEdges(rows.map(row => asCents(row.totalAmount))).map(value => value / 100)
    : priceEdges(rows.map(row => row.totalAmount));
  if (!unique.length) return [];
  if (unique.length === 1) {
    return [{ key: "q1", label: moneyLabel(unique[0]), min: unique[0], max: unique[0] }];
  }
  const buckets: { key: string; label: string; min: number; max: number | null }[] = [];
  for (let i = 0; i < unique.length - 1; i += 1) {
    const min = unique[i];
    const max = unique[i + 1];
    const last = i === unique.length - 2;
    buckets.push({
      key: `q${i + 1}`,
      label: last ? `${moneyLabel(min)} ou mais` : `${moneyLabel(min)} a ${moneyLabel(max)}`,
      min,
      max: last ? null : max,
    });
  }
  return buckets;
}

function priceKey(amount: number, buckets: { key: string; min: number; max: number | null }[]): string {
  const found = buckets.find((bucket) => bucket.max === null || amount < bucket.max || (bucket.max === bucket.min && amount === bucket.min));
  return found?.key ?? buckets[buckets.length - 1]?.key ?? "q1";
}

function leadDays(row: CommercialAnalysisRow): number {
  const created = localDateParts(row.createdAt, REPORT_TIME_ZONE);
  return civilDayNumber({
    year: row.startDate.getUTCFullYear(),
    month: row.startDate.getUTCMonth() + 1,
    day: row.startDate.getUTCDate(),
  }) - civilDayNumber(created);
}

function leadTimeRows(rows: CommercialAnalysisRow[], year: number, month: number | null): {
  considered: CommercialAnalysisRow[];
  excluded: number;
} {
  const considered: CommercialAnalysisRow[] = [];
  let excluded = 0;
  for (const row of rows) {
    const created = localDateParts(row.createdAt, REPORT_TIME_ZONE);
    if (created.year !== year) continue;
    if (month != null && created.month !== month) continue;
    const lead = leadDays(row);
    if (lead < 0) {
      excluded += 1;
      continue;
    }
    considered.push(row);
  }
  return { considered, excluded };
}

function leadBucket(days: number): LeadTimeBucketKey {
  return LEAD_TIME_BUCKETS.find((bucket) => bucket.maxDays === null || days <= bucket.maxDays)!.key;
}

function discountKey(percent: number): string {
  if (!percent) return "0";
  if (percent <= 5) return "0-5";
  if (percent <= 10) return "5-10";
  if (percent <= 20) return "10-20";
  return "20+";
}

export function commercialDurationHours(startDate: Date, endDate: Date): number | null {
  let end = endDate.getTime();
  const start = startDate.getTime();
  if (end < start) end += 86_400_000;
  if (end <= start) return null;
  return (end - start) / 3_600_000;
}

function durationKey(row: CommercialAnalysisRow): string | null {
  if (row.type === "OVERNIGHT") return "overnight";
  const hours = commercialDurationHours(row.startDate, row.endDate);
  if (hours === null) return null;
  if (hours <= 4) return "0-4";
  if (hours <= 6) return "4-6";
  if (hours <= 8) return "6-8";
  return "8+";
}

function durationSegments(rows: CommercialAnalysisRow[]): CommercialSegment[] {
  const valid = rows.filter((row) => durationKey(row) !== null);
  const totals = summarize(valid);
  const slots = [
    ...DURATION_BUCKETS.map((bucket) => ({ key: bucket.key, label: bucket.label })),
    { key: "overnight", label: "Pernoite" },
  ];
  const map = new Map(slots.map((slot) => [slot.key, emptyAcc()]));
  for (const row of valid) {
    const key = durationKey(row)!;
    const acc = map.get(key) ?? emptyAcc();
    addRow(acc, row);
    const hours = commercialDurationHours(row.startDate, row.endDate);
    if (hours && hours > 0) {
      acc.hours += hours;
      acc.hoursCount += 1;
      if (row.approved) acc.rentalSum = addReportMoney(acc.rentalSum, row.basePrice);
    }
    map.set(key, acc);
  }
  return slots
    .map((slot) => {
      const acc = map.get(slot.key) ?? emptyAcc();
      return toSegment(slot.key, slot.label, acc, totals, {
        avgHours: ticket(acc.hours, acc.hoursCount),
        revenuePerHour: acc.hours > 0 ? money(acc.closedSum) / acc.hours : null,
        rentalPerHour: acc.hours > 0 ? money(acc.rentalSum) / acc.hours : null,
      });
    })
    .filter((segment) => segment.proposals > 0);
}

function isRequired(line: CommercialServiceLine, guestNumber: number | null): boolean {
  return isGuestRequiredService(line, guestNumber ?? 0);
}

function serviceSegments(rows: CommercialAnalysisRow[]): CommercialSegment[] {
  const totals = summarize(rows);
  const map = new Map<string, { label: string; required: boolean; acc: Acc }>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const line of row.proposalServices) {
      let item = map.get(line.serviceId);
      if (!item) {
        item = { label: line.name, required: false, acc: emptyAcc() };
        map.set(line.serviceId, item);
      }
      if (isRequired(line, row.guestNumber)) item.required = true;
      if (!seen.has(line.serviceId)) {
        seen.add(line.serviceId);
        addRow(item.acc, row);
      }
      if (row.approved && line.amount !== null && line.amount !== undefined) {
        item.acc.serviceRevenue = addReportMoney(item.acc.serviceRevenue, line.amount);
        item.acc.serviceRevenueKnown = true;
      }
    }
  }
  return [...map.entries()]
    .map(([key, item]) =>
      toSegment(key, item.label, item.acc, totals, {
        adhesion: rate(item.acc.proposals, totals.proposals),
        serviceRevenue: item.acc.serviceRevenueKnown ? money(item.acc.serviceRevenue) : null,
        required: item.required,
      }),
    )
    .sort((a, b) => b.proposals - a.proposals || a.label.localeCompare(b.label, "pt-BR"));
}

function emptyDimensions(): Record<CommercialDimension, CommercialSegment[]> {
  return {
    category: [],
    channel: [],
    weekday: [],
    guests: [],
    price: [],
    leadTime: [],
    discount: [],
    duration: [],
    services: [],
  };
}

export function buildCommercialAnalysis(
  rows: CommercialAnalysisRow[],
  previousRows: CommercialAnalysisRow[],
  year: number,
  month: number | null = null,
  maxGuest?: number | null,
): CommercialAnalysisData {
  const period = commercialPeriod(year, month);
  const previousPeriod = commercialPeriod(year - 1, month);
  const current = startDateRows(rows, period);
  const previous = startDateRows(previousRows, previousPeriod);
  const summary = summarize(current);
  const lead = leadTimeRows(rows, year, month);
  const prices = priceBuckets(current);

  const dimensions = emptyDimensions();
  dimensions.category = groupBy(
    current,
    [
      ...EVENT_CATEGORIES.map((key) => ({ key, label: CATEGORY_LABELS[key] })),
      { key: "NONE", label: "Sem categoria" },
    ],
    (row) => categoryKey(row.eventCategory),
  );
  dimensions.channel = groupBy(
    current,
    CHANNELS.map((channel) => ({ key: channel.key, label: channel.label })),
    (row) => ((CHANNELS.some((channel) => channel.key === row.trafficSource) ? row.trafficSource : "OTHER")),
  );
  dimensions.weekday = groupBy(
    current,
    WEEKDAYS.map((day) => ({ key: day.key, label: day.label })),
    (row) => weekdayKey(row.startDate),
  );
  dimensions.guests = groupBy(
    current,
    [...GUEST_BUCKETS.map((bucket) => ({ key: bucket.key, label: GUEST_LABELS[bucket.key] })),
      ...(useIndicatorReports() && current.some(row=>row.guestNumber==null)?[{ key:"unknown",label:"Sem informação" }]:[])],
    (row) => useIndicatorReports()?guestRange(row.guestNumber):guestBucket(row.guestNumber),
  );
  dimensions.price = groupBy(
    current,
    prices.map((bucket) => ({ key: bucket.key, label: bucket.label })),
    (row) => priceKey(useIndicatorReports()?asCents(row.totalAmount)/100:row.totalAmount, prices),
  );
  dimensions.leadTime = groupBy(
    lead.considered,
    LEAD_TIME_BUCKETS.map((bucket) => ({ key: bucket.key, label: LEAD_TIME_LABELS[bucket.key] })),
    (row) => leadBucket(leadDays(row)),
  );
  dimensions.discount = groupBy(
    current,
    DISCOUNT_BUCKETS.map((bucket) => ({ key: bucket.key, label: bucket.label })),
    (row) => discountKey(row.discountPercent),
  ).map((segment) => {
    const rowsInBucket = current.filter((row) => discountKey(row.discountPercent) === segment.key);
    return {
      ...segment,
      discountAmount: money(rowsInBucket.reduce((sum, row) => addReportMoney(sum, row.discountAmount), 0)),
    };
  });
  dimensions.duration = durationSegments(current);
  dimensions.services = serviceSegments(current);

  const capacityValid = typeof maxGuest === "number" && Number.isInteger(maxGuest) && maxGuest > 0;

  return {
    year,
    month,
    population: "startDate",
    leadTimePopulation: "createdAt",
    summary: {
      ...summary,
      previous: previous.length > 0 ? summarize(previous) : null,
    },
    capacity: capacityValid ? { maxGuest } : null,
    leadTimeExcluded: lead.excluded,
    discountNote: "O desconto é o valor vigente da proposta; o histórico completo não entra neste cruzamento.",
    dimensions,
  };
}
