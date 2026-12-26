import {catalogContracts} from "./catalog-schemas";
import {compactContract} from "./compact-contract";
import {agendaContracts,agendaHints} from "./agenda-schemas";
import { dictionary } from "./metric-dictionary";
import { calendarReaders, paymentReaders, quoteReaders, reportReader as analysis } from "../use-cases/venue/read-permissions";
import {indicatorContracts,hints,metricInput} from "./indicator-schemas";
import Ajv from "ajv/dist/2020";
import formats from "ajv-formats";
import { createHmac } from "node:crypto";
import type { Prisma } from "@prisma/client";
import definitions from "./contracts.json";

export type DB = Prisma.TransactionClient;
export type Session = {
  privateAR756?: boolean;
  pricing?: boolean;
  services?: boolean;
  availability?: boolean;
  occupancy?: boolean;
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
  weekdays?: number[];
  preferredDate?: string;
  fromTime?: string;
  untilTime?: string;
  overnight?: boolean;
  weekday?: number;
  dayType?: string;
  comparison?: string;
  relative?: boolean;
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
    [],
  ],
  get_pricing: [
    "Consultar catálogo e simular orçamento em centavos sem salvar. Usar só referências do catálogo.",
    ["pricing:read"],
    ["VIEW_VENUE_PRICES"],
  ],
  get_occupancy: [
    "Somar minutos da agenda por união, sem inferir horas vendáveis.",
    [agenda],
    [analysis],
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
    [analysis],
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
const privateRegistry:typeof tools={...tools,
  get_service_catalog:["Serviços ativos. Use menu com serviceRef sob pedido. Zero requer confirmação, nunca implica inclusão. Para continuar repita os filtros e cursor.",["services:read"],["VIEW_VENUE_SERVICES"]],
  get_pricing:["Locação em centavos. Use date para tarifa efetiva. Piso separado, sem orçamento ou garantia de agenda. Continue com filtros e cursor.",["pricing:read"],["VIEW_VENUE_PRICES"]],
};
export const registry=(s:Session)=>s.privateAR756?privateRegistry:tools;
export const sectionRights = {
  features: "VIEW_VENUE_AMENITIES", services: "VIEW_VENUE_SERVICES",
  rental_categories: "VIEW_VENUE_PRICES", rules: "VIEW_VENUE_RULES",
} as const;
export function sections(s: Session) {
  if(s.privateAR756) return [];
  return Object.entries(sectionRights).filter(([,right]) => has(s,right)).map(([key]) => key);
}
// An older grant must not inherit new venue fields just because the role changes.
const privateRights = new Set([
  "USE_MCP", "VIEW_VENUE_INFO", analysis, "VIEW_MCP_FINANCE", ...paymentReaders, ...calendarReaders,
]);
export function effectiveRights(current: string, granted: string[], privatePilot: boolean, features:{pricing?:boolean;services?:boolean}={}) {
  const rights = current.split(",").map(right => right.trim()).filter(right =>
    right && granted.includes(right) && (!privatePilot || privateRights.has(right) ||
      (features.pricing && right===sectionRights.rental_categories) || (features.services && right===sectionRights.services)));
  return [...new Set(rights)].sort();
}
const alternatives: Record<string, readonly string[]> = {
  get_availability: calendarReaders,
  get_financial_summary: paymentReaders,
};
const privateTools = new Set([
  "get_data_capabilities", "get_metric_definitions", "get_business_context",
  "get_commercial_analytics", "get_financial_summary",
]);
// The deployment gate is independent of permission to read the equivalent panel resource.
export function permitted(s: Session, name: string) {
  if (!Object.prototype.hasOwnProperty.call(registry(s), name)) return false;
  if (s.privateAR756 && !privateTools.has(name) &&
      !(name==="get_pricing" && s.pricing===true) &&
      !(name==="get_service_catalog" && s.services===true) &&
      !(name==="get_availability" && s.availability===true) &&
      !(name==="get_occupancy" && s.occupancy===true) &&
      !(s.commercialStudies === true && (name === "get_lead_time" || name === "get_visit_analytics"))) return false;
  const [, scopes, rights, mode] = registry(s)[name];
  const any = alternatives[name];
  return has(s, "USE_MCP", ...rights) &&
    scopes.every(scope => s.scopes.includes(scope)) &&
    (!mode || s.modes.includes(mode)) &&
    (!any || any.some(right => has(s,right)));
}
export const allowed = (s: Session) => Object.keys(registry(s)).filter(name => permitted(s, name)).sort();
export const canQuote = (s: Session) => !s.privateAR756 && permitted(s, "get_pricing") &&
  s.modes.includes("quote") && quoteReaders.some(right => has(s,right));
export function visibleMetrics(s: Session) {
  return Object.entries(dictionary).map(([group,entry]):[string,typeof entry] =>
    s.privateAR756 && group==="agenda" ? [group,[entry[0],entry[1],entry[2],{busyMinutes:"União em minutos, sem provisórios. Sem taxa vendável."}]] : [group,entry]
  ).filter(([group, [tool]]) =>
    permitted(s, tool) && (group !== "pricing" || canQuote(s)));
}
export function authorizeArgs(s: Session, name: string, a: Args) {
  if (s.privateAR756 && agendaHints[name]) return;
  if (name === "get_availability" && a.startTime) ensure(permitted(s,"get_pricing"), "UNSUPPORTED");
  if (name === "get_business_context" && a.section)
    ensure(sections(s).includes(a.section), "STALE_CURSOR");
  if (name === "get_pricing" && a.mode === "quote") {
    ensure(canQuote(s), "UNSUPPORTED");
    if (a.optionalRefs !== undefined) ensure(has(s, sectionRights.services), "UNSUPPORTED");
  }
  // The panel's aggregate report does not include a dated list of appointments.
  if (name === "get_occupancy" && !permitted(s, "get_availability"))
    ensure(a.year !== undefined && !a.group && a.previousYear === undefined, "UNSUPPORTED");
  if (name === "get_service_analytics" && !has(s,sectionRights.services))
    ensure(!a.serviceRef && !a.group && !a.month, "UNSUPPORTED");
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
export const schemas=compile(definitions);
const catalogSchemas=compile(catalogContracts);
export const privateSchemas:typeof schemas={...schemas,...catalogSchemas,...compile(indicatorContracts(),true),...compile(agendaContracts)};
// Specialize invariant fields in private responses before interning shared subtrees.
function discoveryOutput(key:string,schema:object) {
  const copy=structuredClone(schema) as {properties?:Record<string,object>,oneOf?:{properties:Record<string,object>}[],$defs:Record<string,object>};
  const meta=/^get_(metric_definitions|data_capabilities|business_context)_out$/.test(key);
  for (const {properties:p} of copy.oneOf ?? [copy]) {
    if(!p) continue;
    if(meta) Object.assign(p,{period:{const:null},unavailable:key==="get_business_context_out"?p.unavailable:{const:[]}});
    if(meta || /^get_(lead_time|financial_summary|commercial_analytics)_out$/.test(key)) p.measures={const:[]};
    if(key==="get_business_context_out") p.filtersApplied={const:{}};
    Object.assign(p,{cacheStatus:{const:"bypass"},freshnessSeconds:{const:0},expiresAt:{const:null}});
  }
  const { $defs, ...root }=copy;
  const needed:Record<string,object>={};
  function visit(node:object) {
    for(const [,id] of JSON.stringify(node).matchAll(/#\/\$defs\/(\w+)/g)) {
      if(!needed[id]) {needed[id]=$defs[id];visit($defs[id]);}
    }
  }
  visit(root);
  return {...root,$defs:needed};
}
const compactOutputs=Object.fromEntries(Object.entries(privateSchemas)
  .filter(([key])=>key.endsWith("_out")).map(([key,value])=>{
    const schema=compactContract(discoveryOutput(key,value.schema));
    return [key,{schema}];
  }));
// Project the same operation restrictions into discovery, without mutating shared schemas.
function inputFor(s: Session, name: string, schema: object): object {
  if (s.privateAR756 && (agendaHints[name] || name==="get_pricing" || name==="get_service_catalog")) return schema;
  if (name === "get_metric_definitions") {
    const metrics = visibleMetrics(s);
    const groups = metrics.map(([group]) => group);
    const keys = metrics.flatMap(([, entry]) => Object.keys(entry[3]));
    return metricInput(groups, keys, !!s.privateAR756);
  }
  if (name === "get_pricing") {
    const [catalog, quote] = definitions.get_pricing_in.oneOf;
    if (!canQuote(s)) return catalog;
    if (!has(s, sectionRights.services)) {
      const { optionalRefs, ...properties } = quote.properties;
      return { type:"object", oneOf:[catalog, {...quote,properties}] };
    }
  }
  if (name === "get_business_context") {
    const [base,page] = definitions.get_business_context_in.oneOf;
    const visible = sections(s);
    return visible.length ? {type:"object",oneOf:[base,{...page,properties:{
      ...page.properties,section:{type:"string",enum:visible}
    }}]} : base;
  }
  if (name === "get_occupancy" && !permitted(s, "get_availability")) {
    const base = definitions.get_occupancy_in.oneOf[0];
    const { year, month } = base.properties;
    return {...base,properties:{year,month}};
  }
  if (name === "get_service_analytics" && !has(s,sectionRights.services)) {
    const base = definitions.get_service_analytics_in;
    const { year, category } = base.properties;
    return {...base,properties:{year,category}};
  }
  if (name === "get_availability" && !permitted(s, "get_pricing")) {
    const base = definitions.get_availability_in;
    const { start,horizonDays } = base.properties;
    return {...base,properties:{start,horizonDays}};
  }
  return schema;
}
export function listTools(s: Session) {
  const catalog=s.privateAR756?privateSchemas:schemas;
  return allowed(s).map((name) => ({
    name,
    description: s.privateAR756 && (name==="get_service_catalog" || name==="get_pricing") ? privateRegistry[name][0] : s.privateAR756 && agendaHints[name] ? agendaHints[name] : name === "get_pricing" && !canQuote(s) ? "Consultar categorias do catálogo sem simulação." : tools[name][0]+(s.privateAR756 && hints[name]?" "+hints[name]:""),
    inputSchema: inputFor(s, name, catalog[name + "_in"].schema),
    outputSchema: (s.privateAR756 && (s.availability || s.occupancy || s.pricing || s.services) ? compactOutputs : catalog)[name + "_out"].schema,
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
