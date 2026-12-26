import {readCatalog} from "./catalog";
import {privateAgenda} from "./agenda";
import { hints } from "./indicator-schemas";
import {indicators} from "./indicators";
import { randomUUID } from "node:crypto";
import { EventCategory } from "@prisma/client";
import {
  Args,
  DB,
  Session,
  allowed,
  permitted,
  visibleMetrics,
  authorizeArgs,
  canQuote,
  dimensions,
  ensure,
  Failure,
  period,
  schemas,privateSchemas,
  sign,
  registry,
  iso,
  bounded,
  safeCount,
} from "./policy";
import { options, sales, services, financial, lead, split } from "./analytics";
import { context, pricing } from "./context";
import { schedule, visits } from "./schedule";

function definitions(s: Session, a: Args) {
  const entries = visibleMetrics(s).flatMap(([group, [, base, population, metrics]]) => {
    if (a.group && group !== a.group) return [];
    return Object.entries(metrics)
      .filter(([key]) => !a.keys || a.keys.includes(key))
      .map(([key, formula]) => ({
        key,
        formula,
        population: key === "receivedCents" ? "Pagamentos registrados" : population,
        base: key === "receivedCents" ? "paymentDate" : base,
        denominator: formula.split(" / ")[1] || null,
        absence: "Sem base ou cobertura, indisponível",
        unit: /Days$/.test(key)
          ? "day"
          : /Minutes$/.test(key)
            ? "minute"
            : /Cents$|Ticket$|Revenue$|quoteTotal/.test(key)
              ? "BRL_cent"
              : /conversion|occupancy|Rate|Ratio|adherence/.test(key)
                ? "fraction"
                : "count",
      }));
  });
  if (!entries.length && !a.group && !a.keys)
    return { data: { definitions: [] }, limitations: ["Nenhuma métrica disponível nas permissões atuais."] };
  ensure(entries.length && (!a.keys || entries.length === a.keys.length), "UNSUPPORTED");
  return { data: { definitions: entries.sort((x, y) => x.key.localeCompare(y.key)) } };
}
async function records(db: DB, s: Session, a: Args) {
  ensure(!a.category || Object.keys(EventCategory).includes(a.category));
  const { from, to, period: p } = period(a, "startDate");
  const items = bounded(
    await db.proposal.findMany({
      where: {
        venueId: s.venueId,
        eventCategory: a.category as EventCategory | undefined,
        startDate: { gte: from, lt: to },
      },
      select: {
        startDate: true,
        approved: true,
        eventCategory: true,
        totalAmount: true,
        guestNumber: true,
        trafficSource: true,
      },
      take: 10000,
    }),
    9999,
  );
  const cells = new Map<string, { yes: number; no: number }>();
  const rows = items.map((x) => {
    const fields = split(x);
    const info = {
      period: iso(x.startDate).slice(0, 7),
      category: fields.event_category,
      guestBand: fields.guest_band,
      priceBand: fields.price_band,
      channel: fields.declared_source,
      services: [],
    };
    const key = JSON.stringify(info),
      cell = cells.get(key) || { yes: 0, no: 0 };
    if (x.approved) cell.yes++;
    else cell.no++;
    cells.set(key, cell);
    return { ...info, status: x.approved ? "approved" : "unapproved" };
  });
  for (const cell of cells.values()) {
    safeCount(cell.yes);
    safeCount(cell.no);
    ensure(cell.yes && cell.no, "SUPPRESSED");
  }
  rows.sort((x, y) => sign(s, x).localeCompare(sign(s, y)));
  const version = sign(s, rows, p, a.category);
  const cursor = (i: number, t: number) => [i, t, sign(s, version, i, t)].join(".");
  const [i, t] = a.cursor ? a.cursor.split(".").map(Number) : [0, Date.now() + 300000];
  if (a.cursor)
    ensure(
      [10, 20].includes(i) && i < rows.length && t > Date.now() && cursor(i, t) === a.cursor,
      "STALE_CURSOR",
    );
  return {
    period: p,
    data: { rows: rows.slice(i, i + 10), next: i < 20 && rows.length > i + 10 ? cursor(i + 10, t) : null },
    limitations: ["Amostra generalizada. Serviços omitidos. Não exportar nem identificar."],
  };
}
export async function execute(db: DB, s: Session, name: string, input: unknown) {
  ensure(permitted(s, name), "UNSUPPORTED");
  const catalog=s.privateAR756?privateSchemas:schemas;
  ensure(catalog[name + "_in"].valid(input));
  authorizeArgs(s, name, input as Args);
  if (s.privateAR756 && Object.prototype.hasOwnProperty.call(hints, name)) {
    const { version = "3.0", ...params } = input as Record<string, unknown>;
    input = version === "2.0" ? params : {
      ...(name === "get_commercial_analytics" ? { basis: "startDate" } : {}),
      ...params, version,
    };
  }
  const a = input as Args,
    stamp = new Date().toISOString();
  async function run() {
    switch (name) {
      case "get_data_capabilities":
        return {
          data: {
            tools: allowed(s).map((n) => ({
              name: n,
              scopes: registry(s)[n][1],
              dimensions: n === "get_commercial_analytics" ? dimensions : [],
              options:
                n === "get_commercial_analytics"
                  ? options
                  : n === "get_pricing"
                    ? canQuote(s)
                      ? ["catalog", "quote"]
                      : ["catalog"]
                    : n === "get_service_catalog" ? ["catalog","menu"] : n === "get_lead_time"
                      ? ["proposal"]
                      : [],
            })),
          },
        };
      case "get_metric_definitions":
        return definitions(s, a);
      case "get_business_context":
        return context(db, s, a);
      case "get_service_catalog":
      case "get_pricing":
        if(s.privateAR756) return readCatalog(db,s,a,name);
        return pricing(db, s, a);
      case "get_commercial_analytics":
        return sales(db, s, a);
      case "get_commercial_records":
        return records(db, s, a);
      case "get_visit_analytics":
        return visits(db, s, a);
      case "get_service_analytics":
        return services(db, s, a);
      case "get_lead_time":
        return lead(db, s, a);
      case "get_financial_summary":
        return financial(db, s, a);
      case "get_occupancy":
      case "get_availability":
        if(s.privateAR756) return privateAgenda(db,s,a,name,stamp);
        return schedule(db, s, a, name === "get_availability");
      default:
        throw new Failure("UNSUPPORTED");
    }
  }
  const out = {
    schemaVersion: "2.0",
    metricDefinitionsVersion: "2.0",
    generatedAt: stamp,
    venue: { ref: sign(s, "venue"), label: s.label },
    period: null,
    filtersApplied: input,
    measures: [],
    unavailable: [],
    limitations: [],
    dataAsOf: stamp,
    cacheStatus: "bypass",
    freshnessSeconds: 0,
    expiresAt: null,
    ...(a.version==="3.0"?{schemaVersion:a.version,metricDefinitionsVersion:a.version,...await indicators(db,s,name,a,stamp)}:await run()),
  };
  ensure(catalog[name + "_out"].valid(out), "INVALID_OUTPUT");
  ensure(Buffer.byteLength(JSON.stringify(out)) <= 60000, "LIMIT");
  return out;
}
export function errorResult(e: unknown, correlation: string = randomUUID()) {
  const code = e instanceof Failure ? e.message : "DEPENDENCY";
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ code, retryable: ["TIMEOUT", "DEPENDENCY"].includes(code), correlation }),
      },
    ],
  };
}
