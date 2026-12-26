import { OCCUPANCY_TYPES } from "../functions/report-occupancy";
import { wallClockNow } from "../functions/report-visit-study";
import { Args, DB, Session, day, iso, ensure, bounded } from "./policy";
import { occupancyPlan } from "./agenda-occupancy";

export type Appointment = { startDate: Date; endDate: Date; type: string };
const minute = 60000;
const civil = (n: number) => iso(new Date(n));
const local = (n: number) => new Date(n).toISOString().slice(0, 16);
const clock = (time: string) => (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * minute;
const check = ["check_setup"];

function availabilityPlan(a: Args, now: number) {
  const first = Date.parse(a.start);
  const exact = a.mode === "window",
    daily = a.mode === "day";
  const count = exact ? 1 : a.horizonDays;
  ensure(
    first >= Math.floor(now / day) * day &&
      civil(first) === a.start &&
      first + count * day < Date.UTC(10000, 0, 1),
  );
  const duration = daily ? 0 : a.durationMinutes * minute;
  const begin = daily ? 0 : clock(a.startTime ?? a.fromTime!);
  const finish = daily ? day : a.startTime ? begin + duration : clock(a.untilTime!) + (a.overnight ? day : 0);
  ensure(finish - begin >= duration && finish - begin <= day);
  if (exact) ensure(first + begin > now);
  const from = first + begin,
    to = first + (count - 1) * day + finish;
  ensure(to > now && to < Date.UTC(10000, 0, 1));
  const preferred = a.preferredDate ? Date.parse(a.preferredDate) : first;
  const starts = Array.from({ length: count }, (_, i) => first + i * day).filter(
    (n) => !a.weekdays || a.weekdays.includes(new Date(n).getUTCDay() || 7),
  );
  const limitations = [
    "Fonte DateEvent da agenda. Somente conflitos registrados em São Paulo. Confirme montagem, retirada e agenda antes de reservar. Sem margem automática ou garantia de disponibilidade.",
  ];
  function evaluate(rows: Appointment[]) {
    if (exact) {
      const alerts = new Set(check);
      for (const r of rows)
        if (+r.startDate < to && +r.endDate > from)
          alerts.add(
            r.type === "VISIT"
              ? "visit"
              : r.type === "PROPOSAL"
                ? "provisional"
                : r.type === "OTHER"
                  ? "blocked"
                  : "event",
          );
      if (alerts.has("provisional"))
        limitations.push(
          "Provisório sobreposto exige confirmação e impede gravação enquanto permanecer na agenda.",
        );
      return {
        mode: a.mode,
        window: alerts.size > 1 ? "conflict" : "calendar_free",
        restrictions: [...alerts],
      };
    }
    const busy: { start: number; end: number }[] = [];
    for (const r of rows) {
      const last = busy[busy.length - 1];
      if (last && last.end >= +r.startDate) last.end = Math.max(last.end, +r.endDate);
      else busy.push({ start: +r.startDate, end: +r.endDate });
    }
    let index = 0;
    const days = [],
      candidates: { at: number; distance: number }[] = [];
    for (const start of starts) {
      const end = start + finish;
      while (index < busy.length && busy[index].end <= start + begin) index++;
      if (daily) {
        const conflict = index < busy.length && busy[index].start < end;
        days.push({
          date: civil(start),
          status: conflict ? "has_conflict" : "no_recorded_conflict",
          coverage: "partial",
          window: "unknown",
          restrictions: check,
        });
        continue;
      }
      let at = Math.max(start + begin, (Math.floor(now / minute) + 1) * minute);
      const suggest = (until: number) => {
        if (at + duration <= until) candidates.push({ at, distance: Math.abs(start - preferred) });
      };
      for (let i = index; i < busy.length && busy[i].start < end; i++) {
        suggest(busy[i].start);
        at = Math.max(at, Math.ceil(busy[i].end / minute) * minute);
      }
      suggest(end);
    }
    if (daily) {
      limitations.push(
        "Presença no dia não bloqueia o dia todo. Para verificar um horário, peça o início e a duração.",
      );
      return { mode: a.mode, days };
    }
    candidates.sort((a, b) => a.distance - b.distance || a.at - b.at);
    return {
      mode: a.mode,
      hasMore: candidates.length > 3,
      options: candidates.slice(0, 3).map(({ at }) => ({
        start: local(at),
        end: local(at + duration),
        restrictions: check,
      })),
    };
  }
  return {
    from,
    to,
    start: first,
    end: first + (count - 1) * day,
    respond(rows: Appointment[], invalid: boolean) {
      ensure(!invalid, "NO_COVERAGE");
      return { data: evaluate(rows), limitations };
    },
  };
}

export async function privateAgenda(db: DB, s: Session, a: Args, name: string, stamp: string) {
  const instant = new Date(stamp),
    now = +wallClockNow(instant) + instant.getUTCMilliseconds();
  const plan = name === "get_availability" ? availabilityPlan(a, now) : occupancyPlan(a, now);
  const rows = bounded(
    await db.dateEvent.findMany({
      where: {
        venueId: s.venueId,
        ...("ranges" in plan
          ? {
              OR: plan.ranges.map((p) => ({
                startDate: { lt: new Date(p.end + day) },
                endDate: { gt: new Date(p.start) },
              })),
            }
          : { startDate: { lt: new Date(plan.to) }, endDate: { gt: new Date(plan.from) } }),
      },
      select: {
        venueId: true,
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
    rows.every(
      (r) =>
        r.venueId === s.venueId &&
        (!r.proposalId || r.proposal?.venueId === s.venueId) &&
        (!r.proposal || r.proposal.venueId === s.venueId) &&
        (r.type === "PROPOSAL" || OCCUPANCY_TYPES.includes(r.type)),
    ),
    "NO_COVERAGE",
  );
  const valid = rows.filter(
    (r) => r.startDate instanceof Date && r.endDate instanceof Date && r.endDate > r.startDate,
  );
  valid.sort((a, b) => +a.startDate - +b.startDate);
  return {
    schemaVersion: "2.1",
    metricDefinitionsVersion: "2.1",
    period: { start: civil(plan.start), end: civil(plan.end), zone: "America/Sao_Paulo", base: "calendar" },
    ...plan.respond(valid, valid.length !== rows.length),
  };
}
