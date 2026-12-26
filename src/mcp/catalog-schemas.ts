import contracts from "./contracts.json";

const obj = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const array = (items: object, maxItems = 30) => ({ type: "array", items, maxItems });
const text = { type: "string" },
  flag = { type: "boolean" },
  nil = { type: "null" };
const words = { type: ["string", "null"] };
const count = { type: ["integer", "null"], minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const ref = { ...text, minLength: 1, maxLength: 120 };
const cursor = ref,
  mode = { const: "catalog" };
const rental = obj({ mode, date: { ...text, format: "date", maxLength: 10 }, categoryRef: ref, cursor }, [
  "mode",
]);
const service = {
  oneOf: [
    obj({ mode, guestCount: { type: "integer", minimum: 1, maximum: 2147483647 }, serviceRef: ref, cursor }, [
      "mode",
    ]),
    obj({ mode: { const: "menu" }, serviceRef: ref, cursor }, ["mode", "serviceRef"]),
  ],
};
const base = { ref, name: words };
const rule = obj({
  kind: { enum: ["SURCHARGE", "DISCOUNT", "MINIMUM"] },
  from: words,
  to: words,
  days: words,
  percent: { type: ["number", "null"] },
  minimumCents: count,
});
const price = obj({
  ...base,
  proposalType: text,
  source: { enum: ["venue", "category"] },
  unit: text,
  rateCents: count,
  stay: flag,
  weekdays: array({ type: "integer", minimum: 1, maximum: 7 }, 7),
  minimumMinutes: count,
  minimumNights: count,
  minimumCents: count,
  dateMinimumCents: count,
  publicEnabled: { type: ["boolean", "null"] },
  completeRules: flag,
  rules: array(rule, 1998),
  dayStatus: { enum: ["allowed", "excluded", "unknown", "not_requested"] },
  effectiveStatus: { enum: ["available", "ineligible", "unavailable", "not_requested"] },
  effectiveUnit: words,
  effectiveUnitCents: count,
});
const offering = obj({
  ...base,
  description: words,
  unit: { enum: ["FIXED", "PER_HOUR", "PER_PERSON"] },
  unitPriceCents: count,
  priceStatus: { enum: ["priced", "zero_confirmation", "unavailable"] },
  requiresConfirmation: flag,
  obligation: { enum: ["none", "conditional", "below_threshold", "required", "unknown"] },
  threshold: count,
});
const menu = obj({ sectionIndex: count, section: words, itemIndex: count, name: words, description: words });
const page = (mode: string, item: object, extra = {}) =>
  obj({
    mode: { const: mode },
    currency: { const: "BRL" },
    items: array(item),
    nextCursor: words,
    complete: flag,
    ...extra,
  });
const output = (filtersApplied: object, data: object) =>
  obj({
    schemaVersion: { const: "2.2" },
    metricDefinitionsVersion: { const: "2.2" },
    generatedAt: text,
    dataAsOf: text,
    venue: obj({ ref, label: text }),
    period: nil,
    filtersApplied,
    measures: array({}, 0),
    unavailable: array({}, 0),
    limitations: array(text),
    data,
    cacheStatus: { const: "bypass" },
    freshnessSeconds: { const: 0 },
    expiresAt: nil,
  });
export const capabilities = structuredClone(contracts.get_data_capabilities_out);
const entry = capabilities.properties.data.properties.tools.items.properties;
entry.name.enum.push("get_service_catalog");
entry.scopes.items.enum.push("services:read");
export const catalogContracts = {
  get_pricing_in: rental,
  get_pricing_out: output(rental, page("catalog", price)),
  get_service_catalog_in: service,
  get_service_catalog_out: output(service, {
    oneOf: [
      page("catalog", offering),
      page("menu", menu, {
        serviceRef: ref,
        menuStatus: { enum: ["absent", "empty", "invalid", "present"] },
      }),
    ],
  }),
};
