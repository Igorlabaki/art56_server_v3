// Private 2.1 contracts. Reuse definitions to keep tools/list within the transport limit.
const obj = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const ref = (key: string) => ({ $ref: "#/$defs/" + key });
const array = (items: object, maxItems: number) => ({ type: "array", items, maxItems });
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const values = (...choices: string[]) => ({ type: "string", enum: choices });
const integer = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const text = { type: "string" },
  num = { type: "number" },
  bool = { type: "boolean" },
  nil = { type: "null" };
const date = { type: "string", format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" };
const time = { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" };
const weekday = integer(1, 7),
  durationMinutes = integer(1, 1440);
const horizon = {
  start: date,
  horizonDays: integer(1, 180),
  weekdays: { ...array(weekday, 7), minItems: 1, uniqueItems: true },
};
const search = { mode: values("alternatives"), ...horizon, durationMinutes, preferredDate: date };
const required = ["mode", "start", "horizonDays", "durationMinutes"];
const availability = {
  oneOf: [
    obj({ mode: values("day"), ...horizon }, ["mode", "start", "horizonDays"]),
    obj({ mode: values("window"), start: date, startTime: time, durationMinutes }),
    obj({ ...search, startTime: time }, [...required, "startTime"]),
    obj({ ...search, fromTime: time, untilTime: time, overnight: bool }, [
      ...required,
      "fromTime",
      "untilTime",
      "overnight",
    ]),
  ],
};
const dayType = values("weekday", "weekend");
const occupancy = obj(
  {
    year: integer(2000, 2100),
    month: integer(1, 12),
    group: values("month", "weekday", "timeBand", "dayType"),
    weekday,
    dayType,
    comparison: values("none", "previousMonth", "previousYear"),
    relative: bool,
  },
  ["year"],
);
const version = { const: "2.1" };
const envelope = (input: string, data: object) =>
  obj({
    schemaVersion: version,
    metricDefinitionsVersion: version,
    generatedAt: text,
    dataAsOf: text,
    venue: obj({ ref: text, label: text }),
    period: obj({
      start: date,
      end: date,
      zone: { const: "America/Sao_Paulo" },
      base: { const: "calendar" },
    }),
    filtersApplied: ref(input),
    measures: array(
      obj({ key: values("events", "visits", "blocks", "total"), unit: { const: "minutes" }, value: num }),
      4,
    ),
    unavailable: array(text, 8),
    limitations: array(text, 12),
    cacheStatus: { const: "bypass" },
    freshnessSeconds: { const: 0 },
    expiresAt: nil,
    data,
  });
const alerts = array(values("check_setup", "visit", "provisional", "blocked", "event"), 5);
const availabilityData = {
  oneOf: [
    obj({
      mode: values("day"),
      days: array(
        obj({
          date,
          status: values("has_conflict", "no_recorded_conflict", "unknown"),
          coverage: values("partial", "none"),
          window: values("unknown"),
          restrictions: alerts,
        }),
        180,
      ),
    }),
    obj({
      mode: values("window"),
      window: values("conflict", "calendar_free", "unknown"),
      restrictions: alerts,
    }),
    obj({
      mode: values("alternatives"),
      options: array(obj({ start: text, end: text, restrictions: alerts }), 3),
      hasMore: bool,
    }),
  ],
};
const minutes = obj({ events: num, visits: num, blocks: num, total: num });
const summary = obj({
  days: integer(1, 366),
  daysWithRecords: integer(0, 366),
  minutes: ref("minutes"),
  averagePerDay: ref("minutes"),
});
const cut = nullable(obj({ start: date, end: date, summary: ref("summary") }));
const report = obj({
  start: date,
  end: date,
  leapYear: bool,
  complete: bool,
  registered: nullable(ref("summary")),
  history: cut,
  today: cut,
  future: cut,
  comparable: cut,
  groups: array(obj({ year: num, key: text, label: text, summary: ref("summary") }), 12),
});
const delta = obj({
  minutes: ref("minutes"),
  averagePerDay: ref("minutes"),
  relative: nullable(
    obj({ events: nullable(num), visits: nullable(num), blocks: nullable(num), total: nullable(num) }),
  ),
});
const occupancyData = obj({
  current: ref("report"),
  reference: nullable(ref("report")),
  difference: nullable(delta),
  coverage: values("observed", "incomplete"),
  series: array(nil, 0),
  sellable: nil,
  inside: nil,
  rate: nil,
  idleMinutes: nil,
  occupancyRate: nil,
});
export const agendaContracts = {
  availability,
  occupancy,
  minutes,
  summary,
  report,
  get_availability_in: availability,
  get_occupancy_in: occupancy,
  get_availability_out: envelope("availability", availabilityData),
  get_occupancy_out: envelope("occupancy", occupancyData),
};
export const agendaHints: Record<string, string> = {
  get_availability:
    "2.1. day só indica presença no dia. window exige hora e duração. alternatives exige duração e hora fixa ou faixa com overnight explícito. Pergunte só o que faltar. Dias ISO 1=segunda a 7=domingo. Até 3 sugestões. Confirme preparação e retirada. Sem preço ou reserva.",
  get_occupancy:
    "2.1. Minutos em união. Grupos históricos por mês, dia ISO (1=segunda), tipo de dia ou faixa de 2h. Só timeBand aceita weekday ou dayType. previousMonth exige mês. Compare dias encerrados, sem inferir demanda, capacidade ou sazonalidade de um ciclo.",
};
