import {indicatorContracts,hints} from "./indicator-schemas";
import Ajv from "ajv/dist/2020";
import formats from "ajv-formats";
import { createHmac } from "node:crypto";
import type { Prisma } from "@prisma/client";
import definitions from "./contracts.json";

export type DB = Prisma.TransactionClient;
export type Session = {
  privateAR756?: boolean;
  commercialStudies?: boolean;
  userId: string;
  venueId: string;
  organizationId: string;
  grant: string;
  revision: string;
  scopes: string[];
  rights: string[];
  label: string;
  key: string;
  modes: string[];
};
export type Args = {
  version?:"3.0";
  priceMode?:"panel"|"fixed";
  priceRange?:{min?:number,max?:number,minExclusive?:boolean,maxExclusive?:boolean};
  guestRange?:Args["priceRange"];
  year: number;
  month?: number;
  start: string;
  end: string;
  horizonDays: number;
  startTime: string;
  durationMinutes: number;
  guestCount: number;
  categoryRef: string;
  optionalRefs: string[];
  section: string;
  cursor: string;
  mode: string;
  date: string;
  proposalType: "PRODUCTION" | "EVENT";
  group: string;
  keys: string[];
  category: string;
  serviceRef: string;
  basis: string;
  previousYear: boolean;
  dimension: string;
  secondary: string;
  compare: string;
  filters: { dimension: string; key: string }[];
};
export class Failure extends Error {}
export function ensure(condition: unknown, code = "INVALID_ARGUMENT"): asserts condition {
  if (!condition) throw new Failure(code);
}
export const sign = (s: Session, ...parts: unknown[]) =>
  createHmac("sha256", s.key)
    .update(JSON.stringify([s.venueId, s.userId, s.grant, s.revision, ...parts]))
    .digest("base64url");
export const has = (s: Session, ...rights: string[]) => rights.every((r) => s.rights.includes(r));
const analysis = "VIEW_VENUE_ANALYSIS";
const calendar = "VIEW_VENUE_CALENDAR";
const commercial = "commercial:read";
const agenda = "agenda:read";
export const dimensions = [
  "event_category",
  "declared_source",
  "weekday",
  "guest_band",
  "price_band",
  "month",
  "year",
];
export const tools: Record<string, [string, string[], string[], string?]> = {
  get_data_capabilities: ["Listar consultas autorizadas e limitações.", [], []],
  get_metric_definitions: ["Explicar métricas autorizadas, população e unidade.", [], []],
  get_business_context: [
    "Consultar cadastro atual. Não inferir inclusões, regras ou capacidade por montagem.",
    ["context:read"],
    ["VIEW_VENUE_INFO"],
  ],
  get_availability: [
    "Consultar conflitos registrados sem garantir reserva ou disponibilidade.",
    [agenda],
    [calendar],
  ],
  get_pricing: [
    "Consultar catálogo e simular orçamento em centavos sem salvar. Usar só referências do catálogo.",
    ["pricing:read"],
    ["VIEW_VENUE_PRICES"],
  ],
  get_occupancy: [
    "Somar minutos da agenda por união, sem inferir horas vendáveis.",
    [agenda],
    [calendar, analysis],
  ],
  get_commercial_analytics: [
    "Analisar propostas por data prevista, em centavos e frações.",
    [commercial],
    [analysis],
    "analytics",
  ],
  get_visit_analytics: [
    "Analisar visitas registradas sem inferir presença.",
    [commercial],
    [analysis],
    "analytics",
  ],
  get_lead_time: ["Ano de criação em São Paulo, somente propostas aprovadas. Use basis=proposal. Dias até o evento, não até a assinatura. Faixas em ordem: 0–7, 8–30, 31–90, 91+.", [commercial], [analysis], "analytics"],
  get_service_analytics: [
    "Analisar serviços históricos sem inferir elegibilidade.",
    [commercial],
    [analysis, "VIEW_VENUE_SERVICES"],
    "analytics",
  ],
  get_financial_summary: [
    "Separar fluxo por pagamento e saldo por coorte.",
    ["finance:read"],
    [analysis, "VIEW_MCP_FINANCE"],
    "finance",
  ],
  get_commercial_records: [
    "Consultar amostra protegida sem identificadores.",
    [commercial, "records:read"],
    [analysis, "VIEW_MCP_RECORDS"],
    "records",
  ],
};
export const canQuote = (s: Session) =>
  s.modes.includes("quote") &&
  (s.rights.includes("VIEW_VENUE_PROPOSALS") || s.rights.includes("EDIT_VENUE_INFO"));
const privateTools = new Set([
  "get_data_capabilities", "get_metric_definitions", "get_business_context",
  "get_commercial_analytics", "get_financial_summary",
]);
export function allowed(s: Session) {
  return Object.keys(tools)
    .filter((n) => {
      if (s.privateAR756 && !privateTools.has(n) &&
          !(s.commercialStudies === true && (n === "get_lead_time" || n === "get_visit_analytics"))) return false;
      const [, scopes, rights, mode] = tools[n];
      return (
        has(s, "USE_MCP", ...rights) &&
        scopes.every((k) => s.scopes.includes(k)) &&
        (!mode || s.modes.includes(mode)) &&
        (mode !== "finance" ||
          s.rights.some((k) => ["VIEW_PROPOSAL_PAYMENTS", "EDIT_PROPOSAL_PAYMENTS"].includes(k)))
      );
    })
    .sort();
}
const ajv = new Ajv({ strict: false, ownProperties: true });
formats(ajv);
function compile(defs:Record<string,object>, extendedOnly=false){return  Object.fromEntries(
  Object.keys(defs)
    .filter((k) => /_(in|out)$/.test(k) && (!extendedOnly || !!hints[k.replace(/_(in|out)$/, "")] ||
      /^get_(lead_time|visit_analytics)_/.test(k)))
    .map((k) => {
      const deps: Record<string, object> = {};
      function collect(obj: object) {
        for (const [, name] of JSON.stringify(obj).matchAll(/#\/\$defs\/(\w+)/g)) {
          if (!deps[name]) {
            deps[name] = defs[name];
            collect(defs[name]);
          }
        }
      }
      collect(defs[k]);
      const schema = { type: "object", ...defs[k], $defs: deps };
      return [k, { schema, valid: ajv.compile(schema) }];
    }),
);
}
export const schemas=compile(definitions), privateSchemas={...schemas,...compile(indicatorContracts(),true)};
export function listTools(s: Session) {
  const catalog=s.privateAR756?privateSchemas:schemas;
  return allowed(s).map((name) => ({
    name,
    description: tools[name][0]+(s.privateAR756 && hints[name]?" "+hints[name]:""),
    inputSchema: catalog[name + "_in"].schema,
    outputSchema: catalog[name + "_out"].schema,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }));
}
export const day = 86400000;
export const iso = (date: Date) => date.toISOString().slice(0, 10);
export const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());
export function period(a: Args, base: string) {
  const start = a.date || a.start || iso(new Date(Date.UTC(a.year, (a.month || 1) - 1, 1)));
  const end =
    a.date ||
    a.end ||
    iso(
      new Date(
        a.horizonDays ? Date.parse(start) + (a.horizonDays - 1) * day : Date.UTC(a.year, a.month || 12, 0),
      ),
    );
  const from = new Date(start),
    to = new Date(Date.parse(end) + day);
  const limit = new Date(from);
  limit.setUTCFullYear(limit.getUTCFullYear() + 1);
  ensure(from < to && to <= limit && to.getTime() - from.getTime() <= 366 * day);
  return { from, to, period: { start, end, zone: "America/Sao_Paulo", base } };
}
export function bounded<T>(items: T[], max = 999) {
  ensure(items.length <= max, "LIMIT");
  return items;
}
export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const cents = (v: number) => Math.round(v * 100);
export function safeCount(n: number) {
  ensure(safeCell(n), "SUPPRESSED");
}
export const safeCell = (n: number) => n === 0 || n >= 5;
export function metric(
  key: string,
  value: number | null,
  sample: number,
  unit = "count",
  denominator: number | null = null,
  population = "Propostas por data prevista",
) {
  return { key, value, sample, unit, denominator, population };
}
export const missing = (field: string, reason = "no_coverage") => ({ field, reason });
