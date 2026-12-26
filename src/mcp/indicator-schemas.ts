import { capabilities } from "./catalog-schemas";
import definitions from "./contracts.json";

const object = (properties: Record<string, object | undefined>, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const list = (items: object, maxItems = 30) => ({ type: "array", items, maxItems });
const text = { type: "string", minLength: 1, maxLength: 500 }, count = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const ratio = nullable({ type: "number", minimum: 0 }), average = nullable(count), flag = { type: "boolean" };
const version = { const: "3.0" }, period = { $ref: "#/$defs/period" };
const range = {
  ...object({ min: count, max: count, minExclusive: flag, maxExclusive: flag }, []),
  anyOf: [{ required: ["min"] }, { required: ["max"] }]
};
const commercial = {
  oneOf: definitions.get_commercial_analytics_in.oneOf.map(branch => object({
    ...branch.properties,
    version,
    basis: { enum: ["startDate", "createdAt"] },
    priceMode: { enum: ["panel", "fixed"] },
    priceRange: range,
    guestRange: range
  }, [...branch.required, "version", "basis"]))
};
const finance = definitions.get_financial_summary_in;
const stats = object({
  proposals: count,
  approved: count,
  conversion: ratio,
  quotedCents: count,
  approvedCents: count,
  quoteTicketCents: average,
  closedTicketCents: average,
  guests: count,
  eligibleApproved: count,
  eligibleCents: count,
  perGuestCents: average
});
const coverage = object({ field: text, proposals: count, approvedCents: count, volumeShare: ratio, valueShare: ratio });
const series = object({
  period,
  incomplete: flag,
  priceMode: text,
  cutsCents: list(count, 3),
  summary: stats,
  coverage: list(coverage),
  rows: list(object({ key: text, stats }))
});
const amounts = {
  flowCents: average,
  contractedCents: average,
  appliedCents: average,
  outstandingCents: average,
  creditCents: average,
  advanceCents: count,
  receivedRatio: ratio,
  overdueCents: { type: "null" },
  sample: count
};
const guide = object({ available: list(text), definitions: list(text) });
const meta = object({ version });
const routes: Record<string, object[]> = {
  get_commercial_analytics: [commercial, object({ current: series, previous: nullable(series) })],
  get_financial_summary: [object({ ...finance.properties, version }, [...finance.required, "version"]), object({
    mode: { enum: ["flow", "cohort"] },
    cutoff: { type: "string", format: "date" },
    incomplete: flag,
    summary: object(amounts),
    rows: list(object({ month: finance.properties.month, ...amounts }), 12)
  })],
  get_metric_definitions: [meta, guide], get_data_capabilities: [meta, guide]
};
type Shape = { properties: Record<string, object>, required: string[] };
function variants(schema: object, legacy: boolean): object {
  if ("oneOf" in schema) return { oneOf: (schema.oneOf as object[]).map(item => variants(item, legacy)) };
  const { properties, required } = schema as Shape;
  if (legacy) return object({ ...properties, version: { const: "2.0" } }, [...required, "version"]);
  return object(properties, required.filter(k => k !== "version" && k !== "basis"));
}

export function metricInput(groups: string[], keys: string[], privatePilot: boolean) {
  const [all, byGroup, byKey] = definitions.get_metric_definitions_in.oneOf;
  const legacy = { type: "object", oneOf: groups.length ? [
    all,
    { ...byGroup, properties: { group: { enum: groups } } },
    { ...byKey, properties: { keys: { ...byKey.properties.keys, items: { enum: keys } } } },
  ] : [all] };
  return privatePilot ? { type: "object", oneOf: [variants(meta,false),variants(legacy,true)] } : legacy;
}

export function indicatorContracts() {
  const defs: Record<string, object> = { ...definitions };
  // Private studies expose annual aggregates only.
  const visits = definitions.get_visit_analytics_out;
  defs.get_lead_time_in = object({
    year: { type: "integer", minimum: 2020, maximum: 2100 }, basis: { const: "proposal" }
  });
  defs.get_visit_analytics_out = { ...visits, properties: { ...visits.properties, data: object({
    ...visits.properties.data.properties,
    closedBeforeVisit: nullable(count), medianSample: nullable(count)
  }) } };
  for (const [name, [input, data]] of Object.entries(routes)) {
    const key = name + "_in", out = name + "_out";
    const legacy = (name==="get_data_capabilities" ? capabilities : definitions[out as keyof typeof definitions]) as typeof definitions.get_financial_summary_out;
    defs[key + "Legacy"] = defs[key];
    defs[key] = { oneOf: [variants(input, false), variants(defs[key], true)] };
    const envelope = (changes: object) => ({ ...legacy, properties: { ...legacy.properties, ...changes } });
    defs[out] = {
      oneOf: [envelope({ filtersApplied: { $ref: "#/$defs/" + key + "Legacy" } }), envelope({
        schemaVersion: version,
        metricDefinitionsVersion: version,
        filtersApplied: input,
        data,
        measures: list(text, 0),
        period: name.includes("commercial") || name.includes("financial") ? period : { type: "null" }
      })]
    };
  }
  return defs;
}
export const hints: Record<string, string> = {
  get_commercial_analytics: "Padrão 3.0. Use basis=createdAt para desempenho, startDate para eventos (padrão sem base). Sem data de aprovação. priceRange em centavos e guestRange em pessoas, limites inclusivos salvo minExclusive/maxExclusive. priceMode panel ou fixed.",
  get_financial_summary: "Padrão 3.0. Use mode flow por pagamento ou cohort por evento aprovado. Valores em centavos.",
  get_metric_definitions: "Padrão 3.0 para regras dos indicadores privados.",
  get_data_capabilities: "Padrão 3.0 para capacidades dos indicadores privados."
};
