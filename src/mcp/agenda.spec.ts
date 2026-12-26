import Ajv from "ajv/dist/2020";
import formats from "ajv-formats";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { allowed, DB, listTools, Session, privateSchemas, sign } from "./policy";
import { execute } from "./read";
import { buildOccupancy, occupancyPeriod } from "../functions/report-occupancy";

const A = "get_availability",
  O = "get_occupancy";
const calendar = "VIEW_VENUE_CALENDAR",
  analysis = "VIEW_VENUE_ANALYSIS";
const s: Session = {
  privateAR756: true,
  availability: true,
  occupancy: true,
  commercialStudies: true,
  userId: "u",
  venueId: "A",
  organizationId: "org",
  label: "fixture",
  key: "test",
  grant: "g",
  revision: "r",
  scopes: ["agenda:read", "context:read", "commercial:read", "finance:read"],
  modes: ["finance", "analytics"],
  rights: ["USE_MCP", calendar, analysis, "VIEW_VENUE_INFO", "VIEW_MCP_FINANCE", "VIEW_PROPOSAL_PAYMENTS"],
};
const start = "2026-08-22";
const row = (type = "EVENT", a = "14:00", b = "16:00", date = start) => ({
  type,
  venueId: "A",
  startDate: new Date(date + "T" + a + "Z"),
  endDate: new Date(date + "T" + b + "Z"),
  proposalId: "private-id",
  proposal: { venueId: "A" },
  title: "private-title",
});
type Row = ReturnType<typeof row>;
function reader(rows: Row[]) {
  return { dateEvent: { findMany: vi.fn(async () => rows) } } as unknown as DB;
}
async function call(op: string, input: unknown, rows: Row[] = [], session = s) {
  return (await execute(reader(rows), session, op, input)).data as any;
}
const daily = { mode: "day", start, horizonDays: 1 };
const window = { mode: "window", start, startTime: "16:00", durationMinutes: 60 };
const flexible = {
  mode: "alternatives",
  start,
  horizonDays: 1,
  durationMinutes: 480,
  fromTime: "08:00",
  untilTime: "17:00",
  overnight: false,
};
const year = { year: 2026 };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-08-16T13:00:00Z"));
});
afterEach(() => vi.useRealTimers());
it("requires independent consent, scope and rights in list, guide and calls", async () => {
  const list = listTools(s);
  expect(list).toHaveLength(9);
  const size = Buffer.byteLength(JSON.stringify({ tools: list }));
  const ajv = new Ajv({ strict: false });
  formats(ajv);
  for (const t of list) {
    const validate = ajv.compile(t.outputSchema);
    if ([A, O, "get_data_capabilities", "get_metric_definitions"].includes(t.name)) {
      const answer = await execute(reader([]), s, t.name, t.name === A ? daily : t.name === O ? year : {});
      expect(validate(answer)).toBe(true);
      expect(validate({ ...answer, secret: "x" })).toBe(false);
    }
  }
  expect(size).toBeLessThan(65000);
  expect(JSON.stringify(list.find((x) => x.name === A))).not.toContain("categoryRef");
  for (const [op, input, patch] of [
    [A, daily, { availability: undefined }],
    [O, year, { occupancy: false }],
    [O, year, { rights: ["USE_MCP", calendar] }],
    [A, daily, { rights: ["USE_MCP", analysis] }],
    [A, daily, { scopes: [] }],
    [O, year, { scopes: [] }],
    [A, daily, { rights: [calendar] }],
  ] as const) {
    const user = { ...s, ...patch } as unknown as Session;
    expect(allowed(user)).not.toContain(op);
    if (user.rights.includes("USE_MCP"))
      expect((await call("get_data_capabilities", {}, [], user)).available).not.toContain(op);
    await expect(call(op, input, [], user)).rejects.toThrow("UNSUPPORTED");
    expect(sign(s, s)).not.toBe(sign(user, user));
  }
  expect((await call("get_metric_definitions", {})).available).toContain(A);
  for (const right of [calendar, "VIEW_PROPOSAL_DATES", "VIEW_VENUE_EVENTS"])
    expect((await call(A, window, [], { ...s, rights: ["USE_MCP", right] })).window).toBe("calendar_free");
  expect(
    (await call(O, { ...year, group: "weekday" }, [], { ...s, rights: ["USE_MCP", analysis] })).current
      .groups,
  ).toHaveLength(7);
});
it.each(["EVENT", "VISIT", "OTHER", "PRODUCTION", "BARTER", "OVERNIGHT", "PROPOSAL"])(
  "daily conflicts without detail for %s",
  async (type) => {
    const rows = [row(type, "10:00", "10:15")];
    const answer = await call(A, daily, rows);
    expect(answer.days[0].status).toBe("has_conflict");
    expect(JSON.stringify(answer)).not.toMatch(/private-|10:00|10:15/);
    expect((await call(O, year, rows)).current.registered.minutes.total).toBe(type === "PROPOSAL" ? 0 : 15);
    expect((await call(A, window, rows)).window).toBe("calendar_free");
  },
);
it("distinguishes visit, provisional, adjacent intervals and removal", async () => {
  const visits = [row("VISIT", "10:00", "11:00"), row("PROPOSAL", "10:30", "12:00")];
  expect(
    (await call(A, { ...window, startTime: "10:30", durationMinutes: 90 }, visits)).restrictions,
  ).toEqual(["check_setup", "visit", "provisional"]);
  expect((await call(A, { ...window, startTime: "18:00", durationMinutes: 360 }, visits)).window).toBe(
    "calendar_free",
  );
  expect((await call(A, window, [row()])).window).toBe("calendar_free");
  expect((await call(A, { ...window, startTime: "15:59" }, [row()])).window).toBe("conflict");
  expect((await call(A, window, [row("OTHER", "16:00", "17:00")])).window).toBe("conflict");
  expect((await call(A, daily)).days[0].status).toBe("no_recorded_conflict");
});
it("limits day output, including near São Paulo midnight", async () => {
  vi.setSystemTime(new Date("2026-08-22T02:59:59Z"));
  for (const horizonDays of [1, 30, 31, 60, 90, 180]) {
    const answer = await call(A, { ...daily, start: "2026-08-21", horizonDays });
    expect(answer.days).toHaveLength(horizonDays);
    expect(answer.days[0].date).toBe("2026-08-21");
  }
  expect((await call(A, { ...daily, horizonDays: 31, weekdays: [6] })).days).toHaveLength(5);
});
it("checks next year and scopes exactly one read to the session", async () => {
  const db = reader([row("OTHER", "00:10", "00:30", "2027-01-01")]);
  const out = await execute(db, s, A, { ...window, start: "2026-12-31", startTime: "23:30" });
  expect(out.data).toMatchObject({ window: "conflict" });
  expect(db.dateEvent.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        venueId: "A",
        startDate: { lt: new Date("2027-01-01T00:30Z") },
        endDate: { gt: new Date("2026-12-31T23:30Z") },
      },
      take: 10000,
    }),
  );
  expect(privateSchemas.get_availability_out.valid({ ...out, secret: "x" })).toBe(false);
});
it("never combines gaps, preserves fixed time, preference, earliest minute and explicit overnight", async () => {
  expect((await call(A, flexible, [row("VISIT", "12:00", "13:00")])).options).toEqual([]);
  const short = { ...flexible, durationMinutes: 60 };
  const result = await call(A, short, [row("VISIT", "08:00", "09:00:02")]);
  expect(result.options[0].start).toBe(start + "T09:01");
  const alt = {
    mode: "alternatives",
    start,
    horizonDays: 35,
    weekdays: [6],
    startTime: "14:00",
    durationMinutes: 480,
    preferredDate: "2026-08-29",
  };
  const db = reader([row("EVENT", "14:00", "18:00", alt.preferredDate)]);
  const out = await execute(db, s, A, alt);
  expect(db.dateEvent.findMany).toHaveBeenCalledTimes(1);
  expect(out.data).toMatchObject({
    hasMore: true,
    options: [{ start: start + "T14:00" }, { start: "2026-09-05T14:00" }, { start: "2026-09-12T14:00" }],
  });
  expect(
    (await call(A, { ...short, fromTime: "23:30", untilTime: "01:00", overnight: true })).options[0].end,
  ).toBe("2026-08-23T00:30");
});
it("rejects mixed inputs, invalid dates, past, missing duration, arbitrary filters and venue", async () => {
  for (const input of [
    { ...daily, horizonDays: 181 },
    { ...daily, venueId: "B" },
    { ...daily, start: "2027-02-29" },
    { ...daily, start: "2026-08-15" },
    { ...daily, weekdays: [1, 1] },
    { ...window, start: "2026-08-16", startTime: "09:59" },
    { ...window, durationMinutes: 0 },
    { ...window, durationMinutes: 1441 },
    { ...flexible, startTime: "12:00" },
    { ...flexible, durationMinutes: undefined },
    { ...flexible, overnight: true },
    { ...flexible, untilTime: "10:00" },
  ])
    await expect(call(A, input)).rejects.toThrow("INVALID_ARGUMENT");
  for (const input of [
    { ...year, month: 1, group: "month" },
    { ...year, weekday: 2 },
    { ...year, group: "timeBand", weekday: 1, dayType: "weekday" },
    { ...year, group: "seasonality" },
    { ...year, comparison: "previousMonth" },
    { ...year, relative: true },
    { ...year, start },
  ])
    await expect(call(O, input)).rejects.toThrow("INVALID_ARGUMENT");
});
it("fails closed on incomplete reads, cross venue, unknown type and overflow", async () => {
  for (const bad of [
    row("EVENT", "10:00", "10:00"),
    row("EVENT", "10:01", "10:00"),
    { ...row(), venueId: "C" },
    { ...row(), proposal: { venueId: "B" } },
    row("UNKNOWN"),
  ])
    await expect(call(A, flexible, [bad])).rejects.toThrow("NO_COVERAGE");
  await expect(call(O, year, [{ ...row(), venueId: "C" }])).rejects.toThrow("NO_COVERAGE");
  expect((await call(O, year, [row("EVENT", "11:00", "10:00")])).current.registered).toBeNull();
  await expect(execute({} as DB, s, A, daily)).rejects.toThrow();
  const rows = Array(9999).fill(row());
  expect((await call(A, { ...daily, horizonDays: 180 }, rows)).days[0].status).toBe("has_conflict");
  rows.push(row());
  await expect(call(A, daily, rows)).rejects.toThrow("LIMIT");
  await expect(call(O, year, rows)).rejects.toThrow("LIMIT");
});

it("matches panel union, rounding, bands, weekday and overlapping groups", async () => {
  const rows = [row("VISIT", "15:00", "17:00"), row(), row(), row("EVENT", "14:30", "15:30")];
  const report = await call(O, { year: 2026, month: 8 }, rows);
  expect(report.current.registered.minutes).toEqual({ events: 120, visits: 120, blocks: 0, total: 180 });
  const past = [row("EVENT", "09:00", "11:00", "2024-02-29")];
  const input = { year: 2024, month: 2, group: "timeBand", weekday: 4 };
  const data = await call(O, input, past);
  expect(data.current.groups).toHaveLength(12);
  for (const i of [4, 5])
    expect(data.current.groups[i].summary).toMatchObject({
      days: 5,
      minutes: { events: 60 },
      averagePerDay: { events: 12 },
    });
  past.push(
    row("OTHER", "11:00:10", "11:00:35", "2024-02-29"),
    row("OTHER", "14:00:00", "14:00:20", "2024-02-29"),
  );
  const panel = buildOccupancy(past, occupancyPeriod(2024, 2));
  const output = await call(O, { ...input, weekday: undefined, dayType: "weekday" }, past);
  for (const k of Object.keys(panel.totals) as (keyof typeof panel.totals)[])
    expect(output.current.registered.minutes[k]).toBe(Math.round(panel.totals[k]));
  expect(output.current.registered.minutes.blocks).toBe(1);
  expect(output.series).toEqual([]);
  expect(output.rate).toBeNull();
});
it("splits cross-year and compares January with December", async () => {
  const rows = [
    { ...row("OVERNIGHT", "23:00", "23:59", "2025-12-31"), endDate: new Date("2026-01-01T01:00Z") },
  ];
  const data = await call(O, { ...year, month: 1, comparison: "previousMonth", relative: true }, rows);
  expect(data.current.history.summary.minutes.total).toBe(60);
  expect(data.reference.start).toBe("2025-12-01");
  expect(data.difference.minutes.total).toBe(0);
  expect(data.difference.relative).toMatchObject({ total: 0, visits: null });
});
it("compares only elapsed days, avoids ranking today and separates future", async () => {
  const rows = [15, 16, 17].map((d) => row("EVENT", "09:00", "10:00", "2026-08-" + d));
  const input = { ...year, month: 8, comparison: "previousYear", group: "weekday" };
  const { current, reference, difference } = await call(O, input, rows);
  expect(current.history.end).toBe("2026-08-15");
  expect(reference.comparable.end).toBe("2025-08-15");
  expect(current.registered.minutes.total).toBe(180);
  expect(current.today.summary.minutes.total).toBe(60);
  expect(current.future.summary.minutes.total).toBe(60);
  expect(difference.minutes.total).toBe(60);
  expect(current.groups.map((g: any) => g.label)).toEqual([
    "segunda",
    "terça",
    "quarta",
    "quinta",
    "sexta",
    "sábado",
    "domingo",
  ]);
  for (const month of [8, 9]) {
    vi.setSystemTime(new Date("2026-08-01T03:00Z"));
    const first = await call(O, { ...input, month }, rows);
    expect(first.difference).toBeNull();
    expect(first.current.groups).toEqual([]);
  }
});
it("matches civil dates across leap day and unequal months, including empty comparable days", async () => {
  vi.setSystemTime(new Date("2024-03-02T03:00Z"));
  const data = await call(O, { year: 2024, comparison: "previousYear" }, [
    row("EVENT", "12:00", "13:00", "2024-02-29"),
  ]);
  expect(data.current.history.summary.days).toBe(61);
  expect(data.current.comparable.summary.days).toBe(60);
  expect(data.current.comparable.summary.minutes.total).toBe(0);
  expect(data.reference.comparable.end).toBe("2023-03-01");
  const closed = await call(O, { year: 2024, month: 2, comparison: "previousMonth" });
  expect(closed.current.comparable.summary.days).toBe(29);
  expect(closed.reference.comparable.summary.days).toBe(31);
  const week = Array.from({ length: 7 }, (_, i) => row("EVENT", "09:00", "11:00", "2024-01-0" + (i + 1)));
  const data2 = await call(O, { year: 2024, month: 1, group: "dayType" }, week);
  expect(data2.current.groups.map((g: any) => g.summary.minutes.total)).toEqual([600, 240]);
  vi.setSystemTime(new Date("2024-01-08T03:00Z"));
  const aligned = await call(O, { year: 2024, month: 1, group: "dayType" }, week);
  expect(aligned.current.groups.map((g: any) => g.summary.averagePerDay.total)).toEqual([120, 120]);
});
it("allows zero through five authorized observations, including differences", async () => {
  for (let n = 0; n <= 5; n++) {
    const rows = Array.from({ length: n }, (_, i) => row("EVENT", "10:00", "11:00", "2025-02-0" + (i + 1)));
    const data = await call(O, { year: 2025, month: 2, comparison: "previousMonth", relative: true }, rows);
    expect(data.current.registered.daysWithRecords).toBe(n);
    expect(data.difference.minutes.events).toBe(n * 60);
    expect(data.difference.relative.events).toBeNull();
  }
});
