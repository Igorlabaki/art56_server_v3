import { EventCategory, TrafficSource } from "@prisma/client";
import { wallClockNow } from "../functions/report-visit-study";
import {
  DB,
  Session,
  Args,
  ensure,
  bounded,
  sum,
  cents,
  safeCount,
  safeCell,
  metric,
  missing,
  period,
  day,
  iso,
  sign,
} from "./policy";

type Sale = {
  eventCategory: string | null;
  trafficSource: string;
  approved: boolean;
  guestNumber: number;
  totalAmount: number;
  startDate: Date;
};
export const options = [
  ...Object.keys(EventCategory).map((x) => "event_category=" + x),
  ...Object.keys(TrafficSource).map((x) => "declared_source=" + x),
  ...["1-50", "51-100", "101+"].map((x) => "guest_band=" + x),
  ...["low", "middle", "high"].map((x) => "price_band=" + x),
  ...Array.from({ length: 7 }, (_, i) => "weekday=" + (i + 1)),
];
export function split(x: Sale): Record<string, string> {
  const p = cents(x.totalAmount);
  return {
    event_category: x.eventCategory || "unknown",
    declared_source: x.trafficSource,
    weekday: String(x.startDate.getUTCDay() || 7),
    guest_band:
      x.guestNumber <= 0
        ? "unknown"
        : x.guestNumber <= 50
          ? "1-50"
          : x.guestNumber <= 100
            ? "51-100"
            : "101+",
    price_band: p < 500000 ? "low" : p < 1000000 ? "middle" : "high",
    month: iso(x.startDate).slice(5, 7),
    year: iso(x.startDate).slice(0, 4),
  };
}
function summarize(rows: Sale[], session?: Session) {
  const approved = rows.filter((x) => x.approved),
    n = rows.length,
    c = approved.length;
  // Match the panel's accumulator. Round to cents only at the output boundary.
  return summarizeTotals(n, c, sum(rows.map((x) => x.totalAmount)), sum(approved.map((x) => x.totalAmount)), session);
}
export function summarizeTotals(n: number, c: number, quoted: number, revenue: number, session?: Session) {
  ensure(
    [n, c, cents(quoted), cents(revenue)].every(Number.isSafeInteger) && c >= 0 && n >= c,
    "INVALID_OUTPUT",
  );
  if (session?.privateAR756 !== true) {
    safeCount(c);
    safeCount(n - c);
  }
  return [
    metric("proposals", n, n),
    metric("closed", c, n),
    metric("unapproved", n - c, n),
    metric("conversion", n ? c / n : null, n, "fraction", n),
    metric("quoteTicket", n ? cents(quoted / n) : null, n, "BRL_cent", n),
    metric("closedTicket", c ? cents(revenue / c) : null, c, "BRL_cent", c),
    metric("contractedRevenue", cents(revenue), c, "BRL_cent"),
  ];
}
export function commercial(rows: Sale[], a: Args, session?: Session) {
  ensure(!a.secondary || (a.dimension && a.secondary !== a.dimension));
  const filters = a.filters || [];
  ensure(new Set(filters.map((x) => x.dimension)).size === filters.length);
  for (const f of filters) {
    ensure(options.includes(f.dimension + "=" + f.key), "UNSUPPORTED");
    const keep = rows.filter((x) => split(x)[f.dimension] === f.key);
    summarize(rows.filter((x) => split(x)[f.dimension] !== f.key), session);
    rows = keep;
  }
  const groups = new Map<string, Sale[]>();
  if (a.dimension)
    for (const x of rows) {
      const fields = split(x);
      const key = [fields[a.dimension], fields[a.secondary]].filter(Boolean).join("/");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(x);
    }
  return {
    summary: summarize(rows, session),
    rows: bounded([...groups.keys()].sort(), 30).map((key) => ({
      key,
      measures: summarize(groups.get(key)!, session),
    })),
  };
}
const saleFields = {
  approved: true,
  eventCategory: true,
  trafficSource: true,
  guestNumber: true,
  totalAmount: true,
  startDate: true,
};
export async function sales(db: DB, s: Session, a: Args) {
  const window = period(a, "startDate");
  async function read(p: ReturnType<typeof period>) {
    const rows = bounded(
      await db.proposal.findMany({
        where: { venueId: s.venueId, startDate: { gte: p.from, lt: p.to } },
        select: saleFields,
        take: 5000,
      }),
      4999,
    );
    return { period: p.period, ...commercial(rows, a, s) };
  }
  const current = await read(window);
  let previous = null;
  if (a.compare) {
    const shift = (x: string) => {
      const date = new Date(x);
      date.setUTCFullYear(date.getUTCFullYear() - 1);
      ensure(iso(date).slice(4) === x.slice(4), "UNSUPPORTED");
      return iso(date);
    };
    previous = await read(
      period(
        a.year ? { ...a, year: a.year - 1 } : { ...a, start: shift(a.start), end: shift(a.end) },
        "startDate",
      ),
    );
  }
  return {
    period: window.period,
    data: { current, previous },
    unavailable: current.summary.filter((m) => m.value === null).map((m) => missing(m.key, "no_denominator")),
  };
}

export async function financial(db: DB, s: Session, a: Args) {
  const flow = a.mode === "flow",
    venueId = s.venueId;
  const { from, to, period: p } = period(a, flow ? "paymentDate" : "startDate");
  const sales = flow
    ? []
    : bounded(
        await db.proposal.findMany({
          where: { venueId, approved: true, startDate: { gte: from, lt: to } },
          select: { id: true, startDate: true, totalAmount: true, amountPaid: true },
          take: 4000,
        }),
        3999,
      );
  const payments = bounded(
    await db.payment.findMany({
      where: flow
        ? { venueId, paymentDate: { gte: from, lt: to } }
        : { proposalId: { in: sales.map((x) => x.id) }, paymentDate: { lte: new Date() } },
      select: {
        venueId: true,
        proposalId: true,
        proposal: { select: { venueId: true } },
        amount: true,
        paymentDate: true,
      },
      take: 6000,
    }),
    5999,
  );
  ensure(
    payments.every((x) => x.venueId === venueId && x.proposal?.venueId === venueId && x.amount >= 0),
    "NO_COVERAGE",
  );
  const paid = new Map<string, number>();
  for (const x of payments) paid.set(x.proposalId, (paid.get(x.proposalId) || 0) + cents(x.amount));
  const rows = (a.month ? [a.month] : Array.from({ length: 12 }, (_, i) => i + 1)).map((month) => {
    const group = sales.filter((x) => x.startDate.getUTCMonth() + 1 === month);
    const entries = payments.filter((x) => x.paymentDate.getUTCMonth() + 1 === month);
    if (s.privateAR756 !== true) safeCount(flow ? new Set(entries.map((x) => x.proposalId)).size : group.length);
    let contracted = 0,
      applied = 0,
      outstanding = 0,
      credit = 0;
    for (const x of group) {
      const value = cents(x.totalAmount),
        payment = paid.get(x.id) || 0;
      ensure(x.amountPaid != null && cents(x.amountPaid) === payment, "NO_COVERAGE");
      contracted += value;
      applied += payment;
      outstanding += Math.max(value - payment, 0);
      credit += Math.max(payment - value, 0);
    }
    return {
      month,
      receivedCents: flow ? sum(entries.map((x) => cents(x.amount))) : null,
      contractedCents: flow ? null : contracted,
      appliedCents: flow ? null : applied,
      outstandingCents: flow ? null : outstanding,
      creditCents: flow ? null : credit,
      overdueCents: null,
      receivedRatio: contracted ? applied / contracted : null,
    };
  });
  return {
    period: p,
    data: { rows },
    unavailable: flow
      ? []
      : [
          missing("overdueCents"),
          ...rows
            .filter((r) => !r.contractedCents)
            .map((r) => missing("receivedRatio." + r.month, "no_denominator")),
        ],
  };
}

export async function lead(db: DB, s: Session, a: Args) {
  ensure(a.basis === "proposal", "NO_COVERAGE");
  ensure(!a.category || Object.keys(EventCategory).includes(a.category));
  const { from, to, period: p } = period(a, "createdAt");
  const civil = (dt: Date) => new Date(+dt + 3 * 3600000);
  ensure(a.year >= 2020, "UNSUPPORTED");
  const items = bounded(
    await db.proposal.findMany({
      where: {
        venueId: s.venueId,
        approved: true,
        eventCategory: a.category as EventCategory | undefined,
        createdAt: { gte: civil(from), lt: civil(to) },
      },
      select: { startDate: true, createdAt: true },
      take: 10000,
    }),
    9999,
  );
  const days = items
    .map((x) => (Date.parse(iso(x.startDate)) - Date.parse(iso(wallClockNow(x.createdAt)))) / day)
    .filter((x) => x >= 0)
    .sort((x, y) => x - y);
  const n = days.length,
    buckets = [0, 0, 0, 0];
  for (const x of days) buckets[x <= 7 ? 0 : x <= 30 ? 1 : x <= 90 ? 2 : 3]++;
  safeCount(n);
  const hideBuckets = s.privateAR756 && !buckets.every(safeCell);
  const hideExcluded = s.privateAR756 && !safeCell(items.length - n);
  if (!hideBuckets) buckets.forEach(safeCount);
  if (!hideExcluded) safeCount(items.length - n);
  return {
    period: p,
    data: {
      considered: n,
      excluded: hideExcluded ? null : items.length - n,
      meanDays: n ? sum(days) / n : null,
      leadMedianDays: n ? (days[Math.floor(n / 2)] + days[Math.floor((n - 1) / 2)]) / 2 : null,
      buckets: hideBuckets ? null : buckets,
    },
    limitations: ["Ano de criação das propostas aprovadas. Dias civis até o evento, sem data de assinatura. Faixas 0–7, 8–30, 31–90 e 91+. Intervalos negativos excluídos."],
    unavailable: [
      ...(hideBuckets ? [missing("buckets", "insufficient_sample")] : []),
      ...(hideExcluded ? [missing("excluded", "insufficient_sample")] : []),
      ...(!n ? [missing("meanDays", "no_denominator"), missing("leadMedianDays", "no_denominator")] : []),
    ],
  };
}

export async function services(db: DB, s: Session, a: Args) {
  const { from, to, period: p } = period(a, "startDate");
  ensure(!a.category || Object.keys(EventCategory).includes(a.category));
  const venueId = s.venueId;
  const contracts = bounded(
    await db.proposal.findMany({
      where: {
        venueId,
        approved: true,
        startDate: { gte: from, lt: to },
        eventCategory: a.category as EventCategory | undefined,
      },
      select: { id: true, startDate: true, eventCategory: true },
      take: 4000,
    }),
    3999,
  );
  const ids = new Map(contracts.map((x) => [x.id, x]));
  const rows = bounded(
    await db.proposalService.findMany({
      where: { proposalId: { in: [...ids.keys()] } },
      select: {
        proposalId: true,
        serviceId: true,
        amount: true,
        service: { select: { venueId: true, name: true } },
      },
      take: 6000,
    }),
    5999,
  );
  const key = (x: (typeof contracts)[number]) =>
    a.group === "month"
      ? iso(x.startDate).slice(0, 7)
      : a.group === "category"
        ? x.eventCategory || "unknown"
        : "all";
  const groups = new Map<string, typeof rows>();
  for (const line of rows) {
    ensure(line.service?.venueId === venueId && ids.has(line.proposalId), "NO_COVERAGE");
    const ref = sign(s, "services", line.serviceId);
    if (a.serviceRef && ref !== a.serviceRef) continue;
    const k = ref + "/" + key(ids.get(line.proposalId)!);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(line);
  }
  ensure(!a.serviceRef || groups.size, "NO_COVERAGE");
  const result = bounded([...groups.keys()].sort(), 30).map((k) => {
    const group = groups.get(k)!,
      first = group[0],
      segment = key(ids.get(first.proposalId)!);
    const count = contracts.filter((x) => key(x) === segment).length;
    const buyers = new Set(group.filter((x) => (x.amount ?? 0) > 0).map((x) => x.proposalId)).size;
    safeCount(buyers);
    safeCount(count - buyers);
    safeCount(new Set(group.map((x) => x.proposalId)).size);
    const complete = group.every((x) => x.amount !== null && x.amount >= 0);
    return {
      key: k,
      name: first.service.name,
      contracts: new Set(group.map((x) => x.proposalId)).size,
      eligible: null,
      buyers: null,
      adherence: null,
      revenueCents: complete ? sum(group.map((x) => cents(x.amount!))) : null,
    };
  });
  return {
    period: p,
    data: { rows: result },
    limitations: ["Soma histórica das linhas, sem rateio de descontos ou inferência de adesão."],
    unavailable: [
      missing("eligible"),
      missing("adherence"),
      missing("buyers"),
      ...(result.some((x) => x.revenueCents === null) ? [missing("revenueCents")] : []),
    ],
  };
}
