import { OCCUPANCY_GROUPS } from "../functions/report-occupancy";
import { buildVisitStudy, wallClockNow } from "../functions/report-visit-study";
import {
  DB,
  Session,
  Args,
  ensure,
  bounded,
  metric,
  missing,
  period,
  day,
  iso,
  today,
  safeCount,
  safeCell,
  sign,
  has,
} from "./policy";

type Span = { startDate: Date; endDate: Date; type: string };
export function minutes(rows: Span[], from: number, to: number) {
  const union = (types?: readonly string[]) => {
    let end = from,
      busy = 0;
    for (const x of rows) {
      if (types && !types.includes(x.type)) continue;
      const next = Math.min(to, +x.endDate);
      busy += Math.max(0, next - Math.max(end, +x.startDate));
      end = Math.max(next, end);
    }
    return Math.round(busy / 60000);
  };
  return {
    events: union(OCCUPANCY_GROUPS.events),
    visits: union(OCCUPANCY_GROUPS.visits),
    blocks: union(OCCUPANCY_GROUPS.blocks),
    total: union(),
  };
}
export async function schedule(db: DB, s: Session, a: Args, availability: boolean) {
  const { from, to, period: p } = period(a, "calendar"),
    venueId = s.venueId;
  const window = [a.startTime, a.durationMinutes, a.guestCount, a.categoryRef].filter(
    (v) => v !== undefined,
  ).length;
  if (availability) {
    ensure(a.start >= today() && (window === 0 || window === 4));
    if (window) {
      ensure(has(s, "VIEW_VENUE_PRICES") && s.scopes.includes("pricing:read"), "UNSUPPORTED");
      const cats = bounded(
        await db.venueRentalCategory.findMany({
          where: { venueId, archivedAt: null },
          select: { id: true },
          take: 1000,
        }),
      );
      ensure(cats.some((c) => sign(s, "rental_categories", c.id) === a.categoryRef));
    }
  }
  ensure(!a.previousYear || a.group, "INVALID_ARGUMENT");
  if (a.group === "seasonality") ensure(a.previousYear && !a.month && a.year < Number(today().slice(0, 4)));
  const earlier = new Date(from);
  if (a.previousYear) earlier.setUTCFullYear(earlier.getUTCFullYear() - 1);
  const rows = bounded(
    await db.dateEvent.findMany({
      where: {
        venueId,
        startDate: { lt: new Date(+to + (a.durationMinutes || 0) * 60000) },
        endDate: { gt: earlier },
      },
      select: {
        startDate: true,
        endDate: true,
        type: true,
        proposalId: true,
        proposal: { select: { venueId: true } },
      },
      orderBy: { startDate: "asc" },
      take: 10000,
    }),
    9999,
  );
  ensure(
    rows.every((x) => x.endDate > x.startDate && (!x.proposalId || x.proposal?.venueId === venueId)),
    "NO_COVERAGE",
  );
  if (availability) {
    const days = Array.from({ length: a.horizonDays }, (_, i) => {
      const begin = +from + i * day,
        date = iso(new Date(begin));
      const start = window ? Date.parse(date + "T" + a.startTime + ":00Z") : begin,
        end = window ? start + a.durationMinutes * 60000 : start + day;
      const conflict = (lo: number, hi: number) =>
        rows.some((x) => x.type !== "PROPOSAL" && +x.startDate < hi && +x.endDate > lo);
      return {
        date,
        status: conflict(begin, begin + day) ? "has_conflict" : "no_recorded_conflict",
        coverage: "partial",
        window: window && conflict(start, end) ? "conflict" : "unknown",
        restrictions: [],
      };
    });
    return {
      period: p,
      data: { days },
      limitations: [
        "Agenda parcial. Provisórias e regras comerciais não confirmadas. Ausência de conflito não garante disponibilidade.",
      ],
    };
  }
  const active = rows.filter((x) => x.type !== "PROPOSAL");
  const groups = new Map<
      string,
      { key: string; year: number; busyMinutes: number; rate: null; sellable: null; idleMinutes: null }
    >(),
    series = [];
  const priorEnd = new Date(to);
  priorEnd.setUTCFullYear(priorEnd.getUTCFullYear() - 1);
  for (let t = +earlier; t < +to; t += day) {
    if (t < +from && t >= +priorEnd) continue;
    const dt = new Date(t),
      m = minutes(
        active.filter((x) => +x.startDate < t + day && +x.endDate > t),
        t,
        t + day,
      );
    if (t >= +from && m.total) series.push({ date: iso(dt), minutes: m });
    if (a.group) {
      const key = a.group === "weekday" ? String(dt.getUTCDay() || 7) : iso(dt).slice(5, 7);
      const year = dt.getUTCFullYear(),
        id = year + "/" + key;
      const group = groups.get(id) || {
        key,
        year,
        busyMinutes: 0,
        rate: null,
        sellable: null,
        idleMinutes: null,
      };
      group.busyMinutes += m.total;
      groups.set(id, group);
    }
  }
  const total = minutes(active, +from, +to);
  return {
    period: p,
    data: {
      minutes: total,
      sellable: null,
      inside: null,
      series,
      groups: bounded(
        [...groups.values()].sort((x, y) => x.year - y.year || x.key.localeCompare(y.key)),
        30,
      ),
    },
    measures: [
      metric("busyMinutes", total.total, series.length, "minute", null, "Dias com registros"),
      metric("occupancy", null, series.length, "fraction", null, "Sem grade vendável"),
    ],
    unavailable: [missing("occupancy", "no_denominator"), missing("sellable"), missing("inside")],
    limitations: [
      "União de registros sem provisórias. Dias omitidos sem minutos observados. Sem estimativa de ociosidade.",
    ],
  };
}

export async function visits(db: DB, s: Session, a: Args) {
  const { from, to, period: p } = period(a, "visit"),
    venueId = s.venueId;
  const visits = bounded(
    await db.dateEvent.findMany({
      where: { venueId, type: "VISIT", startDate: { gte: from, lt: to } },
      select: { proposalId: true, startDate: true },
      take: 3000,
    }),
    2999,
  );
  if (s.privateAR756) safeCount(visits.length);
  const ids = [...new Set(visits.flatMap((v) => (v.proposalId ? [v.proposalId] : [])))];
  const proposals = await db.proposal.findMany({
    where: { venueId, id: { in: ids } },
    select: { id: true, approved: true },
  });
  ensure(proposals.length === ids.length, "NO_COVERAGE");
  const closings = s.privateAR756 ? [] : bounded(
    await db.dateEvent.findMany({
      where: { venueId, proposalId: { in: ids }, type: { in: [...OCCUPANCY_GROUPS.events] } },
      select: { proposalId: true, createdAt: true, type: true },
      take: 4000,
    }),
    3999,
  ).map((x) => ({ ...x, proposalId: x.proposalId! }));
  const now = new Date(),
    result = buildVisitStudy({ visits, proposals, closings, now, year: a.year, comparison: [] });
  const { considered, approved, closedBeforeVisit, rate } = result.conversion;
  const { held, upcoming, unlinked } = result.visits;
  const medianSample = s.privateAR756 ? 0 : ids.filter((id) => {
    const anchor = Math.min(
      ...visits
        .filter((v) => v.proposalId === id && v.startDate < wallClockNow(now))
        .map((v) => +v.startDate),
    );
    const closing = Math.min(
      ...closings.filter((x) => x.proposalId === id).map((x) => +wallClockNow(x.createdAt)),
    );
    return Number.isFinite(closing) && closing > anchor;
  }).length;
  if (s.privateAR756) {
    const showSplit = [held, upcoming, unlinked].every(safeCell);
    const showRate = [considered, approved, considered - approved, visits.length - considered,
      ...(showSplit ? [held - considered] : [])].every(safeCell);
    // Never expose a small complement by subtracting a subgroup from a published total.
    return {
      period: p,
      data: { considered: showRate ? considered : null, approved: showRate ? approved : null,
        closedBeforeVisit: null, withVisit: null, withoutVisit: null, medianSample: null },
      measures: [
        metric("scheduled", visits.length, visits.length, "count", null, "Visitas"),
        ...(showSplit ? [
          metric("started", held, visits.length, "count", null, "Visitas vinculadas"),
          metric("future", upcoming, visits.length, "count", null, "Visitas vinculadas"),
          metric("unlinked", unlinked, visits.length, "count", null, "Visitas"),
        ] : []),
        ...(showRate ? [metric("visitRate", rate, considered, "fraction", considered, "Propostas vinculadas")] : []),
      ],
      unavailable: [
        ...(!showSplit ? ["started", "future", "unlinked"].map(k => missing(k, "insufficient_sample")) : []),
        ...(!showRate ? ["considered", "approved", "visitRate"].map(k => missing(k, "insufficient_sample")) :
          !considered ? [missing("visitRate", "no_denominator")] : []),
        ...["closedBeforeVisit", "medianSample", "medianDays", "withVisit", "withoutVisit"].map(k => missing(k, "not_authorized")),
      ],
      limitations: ["Totais por ano da visita. Iniciadas e futuras contam apenas vínculos. Não comprova presença nem causalidade.",
        "Conversão por proposta distinta com visita iniciada, inclusive aprovações anteriores. Sem comparação com propostas sem visita."],
    };
  }
  [held, upcoming, unlinked, approved, considered - approved, closedBeforeVisit, medianSample].forEach(
    safeCount,
  );
  return {
    period: p,
    data: { considered, approved, closedBeforeVisit, withVisit: null, withoutVisit: null, medianSample },
    measures: [
      metric("scheduled", visits.length, visits.length, "count", null, "Visitas"),
      metric("started", held, visits.length, "count", null, "Visitas"),
      metric("future", upcoming, visits.length, "count", null, "Visitas"),
      metric("unlinked", unlinked, visits.length, "count", null, "Visitas"),
      metric("visitRate", rate, considered, "fraction", considered, "Propostas vinculadas"),
      metric("medianDays", result.medianDays, medianSample, "day", null, "Fechamento inferido"),
    ],
    unavailable: [
      missing("withVisit"),
      missing("withoutVisit"),
      ...(!medianSample ? [missing("medianDays")] : []),
      ...(!considered ? [missing("visitRate", "no_denominator")] : []),
    ],
    limitations: ["Ano da visita. Início inferido da agenda. Não comprova comparecimento ou causalidade.",
      "Iniciadas e futuras contam apenas vínculos. Conversão por proposta distinta com visita iniciada, inclusive aprovações anteriores. Mediana até o primeiro fechamento inferido posterior à primeira visita, excluídos fechamentos anteriores ou simultâneos."],
  };
}
