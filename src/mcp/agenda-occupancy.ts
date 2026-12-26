import { BAND_HOURS, OCCUPANCY_GROUPS, OccupancyGroup } from "../functions/report-occupancy";
import { Args, day, ensure, iso } from "./policy";
import type { Appointment } from "./agenda";

const keys = ["events", "visits", "blocks", "total"] as const;
type Key = (typeof keys)[number];
const amounts = <T>(fn: (k: Key) => T) => ({
  events: fn("events"),
  visits: fn("visits"),
  blocks: fn("blocks"),
  total: fn("total"),
});
const empty = () => amounts(() => 0);
const band = BAND_HOURS * 3600000;
const civil = (at: number) => iso(new Date(at));
const weekdayNames = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
function period(year: number, month?: number) {
  return { start: Date.UTC(year, (month ?? 1) - 1, 1), end: Date.UTC(year, month ?? 12, 0) };
}
function dates(p: ReturnType<typeof period>, a: Partial<Args> = {}) {
  return Array.from({ length: 1 + (p.end - p.start) / day }, (_, i) => {
    const at = p.start + day * i,
      date = new Date(at),
      weekday = date.getUTCDay() || 7;
    return {
      at,
      weekday,
      month: date.getUTCMonth() + 1,
      dayType: weekday < 6 ? "weekday" : "weekend",
      ms: empty(),
      bands: a.group === "timeBand" ? Array.from({ length: day / band }, empty) : [],
    };
  }).filter((d) => (!a.weekday || d.weekday === a.weekday) && (!a.dayType || a.dayType === d.dayType));
}
type CivilDay = ReturnType<typeof dates>[number];

// Sweep sorted intervals once per category, charging only the uncovered suffix.
function accumulate(days: CivilDay[], rows: Appointment[], from: number, to: number) {
  const byDate = new Map(days.map((d) => [d.at, d]));
  for (const key of keys) {
    const types: readonly string[] =
      key === "total" ? Object.values(OCCUPANCY_GROUPS).flat() : OCCUPANCY_GROUPS[key as OccupancyGroup];
    let cursor = from;
    for (const r of rows) {
      if (!types.includes(r.type)) continue;
      let start = Math.max(cursor, +r.startDate);
      const end = Math.min(to, +r.endDate);
      if (end <= start) continue;
      cursor = end;
      while (start < end) {
        const midnight = Math.floor(start / day) * day,
          d = byDate.get(midnight);
        const index = Math.floor((start - midnight) / band);
        const next = Math.min(end, midnight + (d?.bands.length ? (index + 1) * band : day));
        if (d) {
          d.ms[key] += next - start;
          if (d.bands.length) d.bands[index][key] += next - start;
        }
        start = next;
      }
    }
  }
}
function summarize(days: CivilDay[], index?: number) {
  const ms = empty();
  let daysWithRecords = 0;
  for (const d of days) {
    const values = index === undefined ? d.ms : d.bands[index];
    for (const k of keys) ms[k] += values[k];
    if (values.total > 0) daysWithRecords++;
  }
  return {
    days: days.length,
    daysWithRecords,
    minutes: amounts((k) => Math.round(ms[k] / 60000)),
    averagePerDay: amounts((k) => ms[k] / 60000 / days.length),
  };
}
function cut(days: CivilDay[]) {
  return days.length
    ? { start: civil(days[0].at), end: civil(days[days.length - 1].at), summary: summarize(days) }
    : null;
}
function grouped(days: CivilDay[], group: string, year: number) {
  if (!group || !days.length) return [];
  if (group === "timeBand")
    return days[0].bands.map((_, i) => {
      const hour = (n: number) => String(n * BAND_HOURS).padStart(2, "0");
      return { year, key: hour(i), label: hour(i) + "–" + hour(i + 1) + "h", summary: summarize(days, i) };
    });
  const map = new Map<string, CivilDay[]>();
  for (const d of days) {
    const key =
      group === "month"
        ? String(d.month).padStart(2, "0")
        : group === "weekday"
          ? String(d.weekday)
          : d.dayType;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(d);
  }
  return [...map]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => ({
      year,
      key,
      label:
        group === "weekday"
          ? weekdayNames[Number(key) % 7]
          : group === "month"
            ? key
            : key === "weekday"
              ? "segunda a sexta"
              : "sábado e domingo",
      summary: summarize(items),
    }));
}

export function occupancyPlan(a: Args, now: number) {
  const today = Math.floor(now / day) * day,
    compare = a.comparison ?? "none";
  ensure(
    !(a.month && a.group === "month") &&
      !(a.weekday && a.dayType) &&
      (!(a.weekday || a.dayType) || a.group === "timeBand") &&
      (compare !== "previousMonth" || a.month) &&
      (!a.relative || compare !== "none"),
  );
  const current = period(a.year, a.month);
  const prior =
    compare === "previousYear"
      ? period(a.year - 1, a.month)
      : compare === "previousMonth"
        ? period(a.month === 1 ? a.year - 1 : a.year, a.month === 1 ? 12 : a.month! - 1)
        : null;
  ensure(!prior || prior.start >= Date.UTC(2000, 0, 1));
  const from = prior?.start ?? current.start,
    to = current.end + day;
  return {
    ...current,
    from,
    to,
    ranges: prior ? [current, prior] : [current],
    respond(rows: Appointment[], invalid: boolean) {
      const main = dates(current, a),
        ref = prior ? dates(prior, a) : [];
      accumulate([...ref, ...main], rows, from, to);
      const history = main.filter((d) => d.at < today);
      let left = history,
        right = ref.filter((d) => d.at < today);
      const limitations = [
        "Fonte DateEvent da agenda. União em minutos por grupo e total, sem provisórios. Sem série diária ou taxa vendável. Feriados incluídos.",
        "Registros atuais, sem garantia de agenda completa ou realização. Hoje e futuro não contam no histórico. Não inferir carteira anterior.",
        "Compare médias por dia civil, inclusive dias vazios. Médias iguais indicam empate. Não classifique grupos ausentes. Sazonalidade exige ciclos equivalentes repetidos. Menor uso não prova demanda ou oportunidade.",
      ];
      if (prior && current.end >= today) {
        // Match civil dates before applying weekday selection. Feb 29 has no substitute.
        const key = (at: number) => civil(at).slice(a.month ? 8 : 5);
        const available = new Set(dates(prior).map((d) => key(d.at)));
        const elapsed = new Set(
          dates(current)
            .filter((d) => d.at < today)
            .map((d) => key(d.at)),
        );
        left = history.filter((d) => available.has(key(d.at)));
        right = right.filter((d) => elapsed.has(key(d.at)));
        limitations.push(
          "Corte parcial até ontem. Dias sem correspondência civil ficam fora do par comparável, inclusive 29/02.",
        );
      }
      if (prior && (!left.length || !right.length)) {
        left = [];
        right = [];
        limitations.push("Sem dias equivalentes encerrados para comparação.");
      }
      if (invalid)
        limitations.push(
          "Intervalo inválido descartado. Cobertura insuficiente para totais, comparação ou classificação.",
        );
      function report(p: typeof current, days: CivilDay[], aligned: CivilDay[]) {
        const year = new Date(p.start).getUTCFullYear();
        return {
          start: civil(p.start),
          end: civil(p.end),
          leapYear: new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1,
          complete: p.end < today,
          registered: invalid || !days.length ? null : summarize(days),
          history: invalid ? null : cut(days.filter((d) => d.at < today)),
          today: invalid ? null : cut(days.filter((d) => d.at === today)),
          future: invalid ? null : cut(days.filter((d) => d.at > today)),
          comparable: invalid ? null : cut(aligned),
          groups: invalid ? [] : grouped(aligned, a.group, year),
        };
      }
      const primary = report(current, main, left),
        reference = prior ? report(prior, ref, right) : null;
      const x = primary.comparable?.summary,
        y = reference?.comparable?.summary;
      const difference =
        x && y
          ? {
              minutes: amounts((k) => x.minutes[k] - y.minutes[k]),
              averagePerDay: amounts((k) => x.averagePerDay[k] - y.averagePerDay[k]),
              relative: a.relative
                ? amounts((k) => (y.minutes[k] > 0 ? (x.minutes[k] - y.minutes[k]) / y.minutes[k] : null))
                : null,
            }
          : null;
      return {
        data: {
          current: primary,
          reference,
          difference,
          coverage: invalid ? "incomplete" : "observed",
          series: [],
          sellable: null,
          inside: null,
          rate: null,
          idleMinutes: null,
          occupancyRate: null,
        },
        measures: primary.registered
          ? keys.map((key) => ({ key, unit: "minutes", value: primary.registered!.minutes[key] }))
          : [],
        unavailable: ["sellable", "inside", "rate", "idleMinutes", "occupancyRate", "series"],
        limitations,
      };
    },
  };
}
