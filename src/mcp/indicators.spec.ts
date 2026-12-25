import { it, expect, vi, afterEach } from "vitest";
import { execute } from "./read";
import { DB, Session, listTools } from "./policy";
import { guestRange, priceEdges } from "../functions/indicator-values";

const session: Session = {
  privateAR756: true,
  userId: "U",
  venueId: "A",
  organizationId: "O",
  revision: "R",
  grant: "G",
  key: "test",
  label: "Teste",
  modes: ["finance", "analytics"],
  scopes: ["commercial:read", "finance:read"],
  rights: ["USE_MCP", "VIEW_VENUE_ANALYSIS", "VIEW_MCP_FINANCE", "VIEW_PROPOSAL_PAYMENTS"]
};
const sale = {
  id: "one",
  startDate: new Date("2026-03-20"),
  createdAt: new Date("2026-01-01T01:00Z"),
  endDate: new Date("2026-03-20T04:00Z"),
  guestNumber: 10,
  eventCategory: null,
  trafficSource: "OTHER",
  approved: true,
  totalAmount: 500,
  amountPaid: 150,
  basePrice: 500,
  discountAmount: 0,
  discountPercent: 0,
  type: "EVENT",
  proposalServices: []
};
const payment = (amount: number, date: string, proposalId = "one") => ({
  amount,
  proposalId,
  venueId: "A",
  paymentDate: new Date(date),
  proposal: { venueId: "A", startDate: sale.startDate }
});
const commercial = "get_commercial_analytics", financial = "get_financial_summary";
const input = { year: 2026, version: "3.0", basis: "startDate" };
function fixture(rows: unknown[], payments: unknown[] = []) {
  const proposal = vi.fn(async () => rows), db = { proposal: { findMany: proposal }, payment: { findMany: async () => payments } } as unknown as DB;
  return {
    proposal,
    db,
    query: (params: object = {}) => execute(db, session, commercial, { ...input, ...params }),
    money: (mode = "cohort") => execute(db, session, financial, { year: 2026, mode, version: "3.0" })
  };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() });
it("uses São Paulo instants and civil event months", async () => {
  const f = fixture([sale]);
  expect((await f.query({ basis: "createdAt", year: 2025, dimension: "month" })).data).toMatchObject({ current: { rows: expect.arrayContaining([{ key: "12", stats: expect.objectContaining({ proposals: 1 }) }]) } });
  expect(f.proposal).toHaveBeenCalledWith(expect.objectContaining({
    where: { venueId: "A", createdAt: { gte: new Date("2025-01-01T03:00Z"), lt: new Date("2026-01-01T03:00Z") } }
  }));
  await expect(execute(f.db, session, commercial, { version: "3.0", start: "2024-02-29", end: "2024-02-29", basis: "startDate", compare: "previous_year" })).rejects.toThrow("UNSUPPORTED");
});
it("rounds half cents per proposal before summing", async () => {
  const rows = [100.125, 200.125].map(totalAmount => ({ ...sale, totalAmount }));
  expect((await fixture(rows).query()).data).toMatchObject({ current: { summary: { approvedCents: 30026 } } });
});
it("computes weighted conversion and reports null for an empty denominator", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...sale, startDate: new Date(Date.UTC(2026, i < 2 ? 0 : 1, 1)), approved: i === 0 || i === 2 }));
  expect((await fixture(rows).query({ dimension: "month" })).data).toMatchObject({
    current: {
      summary: { conversion: 0.2 },
      rows: expect.arrayContaining([expect.objectContaining({ key: "03", stats: expect.objectContaining({ conversion: null }) })])
    }
  });
});
it("uses weighted guests and normalized price boundaries", async () => {
  const rows = [{ ...sale, totalAmount: 100 }, { ...sale, totalAmount: 900, guestNumber: 30 }, { ...sale, guestNumber: 0 }];
  expect((await fixture(rows).query()).data).toMatchObject({ current: { summary: { perGuestCents: 2500 } } });
  expect([0, 50, 51, 100, 101, 150, 151, null].map(guestRange)).toEqual(["0-50", "0-50", "51-100", "51-100", "101-150", "101-150", "151+", "unknown"]);
  expect(priceEdges([1, 1, 1, 1])).toEqual([1]);
  expect((await fixture([4999.995, 10000].map(totalAmount => ({ ...sale, totalAmount }))).query({ dimension: "price_band", priceMode: "fixed" })).data).toMatchObject({ current: { rows: [{ key: "high" }, { key: "middle" }] } });
});
it("separates Other volume from contracted share", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...sale, trafficSource: i < 4 ? "OTHER" : "GOOGLE", totalAmount: i < 4 ? 175 : 50 }));
  expect((await fixture(rows).query()).data).toMatchObject({
    current: {
      coverage: expect.arrayContaining([expect.objectContaining({ field: "source_other", volumeShare: .4, valueShare: .7 })])
    }
  });
});
it("reconciles future entries but excludes them until their civil day", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-03-20T12:00Z"));
  const f = fixture([sale], [payment(100, "2026-03-10"), payment(50, "2026-03-25")]);
  expect((await f.money()).data).toMatchObject({ summary: { appliedCents: 10000, advanceCents: 10000, outstandingCents: 40000, overdueCents: null } });
  expect((await f.money("flow")).data).toMatchObject({ summary: { flowCents: 10000 } });
  vi.setSystemTime(new Date("2026-03-25T12:00Z"));
  expect((await f.money()).data).toMatchObject({ summary: { appliedCents: 15000 } });
});
it("keeps credit separate from debt", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-04-01"));
  const f = fixture([{ ...sale, totalAmount: 100, amountPaid: 130 }, { ...sale, id: "two", totalAmount: 100, amountPaid: 60 }], [payment(130, "2026-03-20"), payment(60, "2026-03-20", "two")]);
  expect((await f.money()).data).toMatchObject({ summary: { outstandingCents: 4000, creditCents: 3000, advanceCents: 0 } });
  await expect(fixture([sale]).money()).rejects.toThrow("NO_COVERAGE");
  await expect(fixture([sale], [{ ...payment(150, "2026-03-10"), venueId: "B" }]).money()).rejects.toThrow("NO_COVERAGE");
});
it("limits discovery, filters and source access", async () => {
  const f = fixture([sale]);
  expect(listTools(session).map(t => t.name)).toEqual([commercial, "get_data_capabilities", financial, "get_metric_definitions"]);
  for (const name of ["get_data_capabilities", "get_metric_definitions"]) expect((await execute(f.db, session, name, { version: "3.0" })).schemaVersion).toBe("3.0");
  await expect(execute(f.db, { ...session, privateAR756: false }, commercial, input)).rejects.toThrow("INVALID_ARGUMENT");
  await expect(execute(f.db, { ...session, modes: ["analytics"] }, financial, { year: 2026, version: "3.0", mode: "flow" })).rejects.toThrow("UNSUPPORTED");
  await expect(f.query({ guestRange: { min: 10, minExclusive: true, max: 10 } })).rejects.toThrow("INVALID_ARGUMENT");
  await expect(f.query({ priceRange: { min: 10 }, guestRange: { min: 0 }, filters: [{ dimension: "weekday", key: "1" }] })).rejects.toThrow("INVALID_ARGUMENT");
  expect(f.proposal).not.toHaveBeenCalled();
  await expect(fixture(Array(5000).fill(sale)).query()).rejects.toThrow("LIMIT");
});
it("handles cross-year payments and independent cash flow", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-04-01"));
  const prior = payment(200, "2025-12-20"), current = payment(300, "2026-01-02");
  const f = fixture([{ ...sale, totalAmount: 1000, amountPaid: 500 }], [prior, current]);
  expect((await f.money()).data).toMatchObject({ summary: { appliedCents: 50000, outstandingCents: 50000 } });
  expect((await fixture([], [current]).money("flow")).data).toMatchObject({ summary: { flowCents: 30000, appliedCents: null } });
});
it("applies range endpoints and rejects conflicting filters", async () => {
  const f = fixture([39, 40, 80, 81].map(guestNumber => ({ ...sale, guestNumber })));
  expect((await f.query({ guestRange: { min: 40, max: 80 } })).data).toMatchObject({ current: { summary: { proposals: 2 } } });
  expect((await f.query({ guestRange: { min: 40, max: 80, minExclusive: true, maxExclusive: true } })).data).toMatchObject({ current: { summary: { proposals: 0 } } });
  await expect(f.query({ guestRange: { min: 40 }, filters: [{ dimension: "guest_band", key: "0-50" }] })).rejects.toThrow("INVALID_ARGUMENT");
});
it("checks group and record caps without truncation", async () => {
  const rows = Array.from({ length: 31 }, (_, i) => ({ ...sale, startDate: new Date(Date.UTC(2026, Math.floor(i / 7), 1 + i % 7)) }));
  const params = { dimension: "month", secondary: "weekday" };
  await expect(fixture(rows).query(params)).rejects.toThrow("LIMIT");
  expect((await fixture(rows.slice(0, 30)).query(params)).data).toMatchObject({ current: { summary: { proposals: 30 } } });
  expect((await fixture(Array(4999).fill(sale)).query()).data).toMatchObject({ current: { summary: { proposals: 4999 } } });
});
it("filters in either order before computing quartiles and keeps legacy results separate", async () => {
  const f = fixture([10, 20, 30, 40, 50, 60, 70, 80].map(totalAmount => ({ ...sale, totalAmount })));
  const filters = [{ dimension: "declared_source", key: "OTHER" }, { dimension: "guest_band", key: "0-50" }];
  const a = await f.query({ dimension: "price_band", filters });
  const b = await f.query({ dimension: "price_band", filters: [...filters].reverse() });
  expect(a.data).toEqual(b.data);
  expect(a.data).toMatchObject({ current: { cutsCents: [2000, 4000, 6000] } });
  expect((await execute(f.db, session, commercial, { year: 2026, version: "2.0" })).schemaVersion).toBe("2.0");
  expect(await execute(f.db, session, commercial, {year:2026})).toMatchObject({
    schemaVersion:"3.0", filtersApplied:{basis:"startDate",version:"3.0"}
  });
  for (const name of ["get_data_capabilities","get_metric_definitions"])
    expect((await execute(f.db,session,name,{})).schemaVersion).toBe("3.0");
  expect((await execute(f.db,session,financial,{year:2026,mode:"flow"})).schemaVersion).toBe("3.0");
  await expect(execute(f.db,session,commercial,{year:2026,version:"4.0"})).rejects.toThrow("INVALID_ARGUMENT");
});
it("keeps the cache out of private calculations and blocks forged identity", async () => {
  const f = fixture([sale]);
  const { cacheReader } = await import("./cache");
  const store = vi.fn();
  await cacheReader(store)({ ...session, modes: [...session.modes, "cache"] }, commercial, input, () => f.query());
  expect(store).not.toHaveBeenCalled();
  await expect(f.query({ venueId: "B" })).rejects.toThrow("INVALID_ARGUMENT");
  await expect(f.query({ basis: "approvedAt" })).rejects.toThrow("INVALID_ARGUMENT");
});
it("groups event dates by wall clock even when local midnight would move them to December", async () => {
  const f = fixture([{...sale, startDate: new Date("2026-01-01T00:00Z")}]);
  const result = await f.query({dimension:"month"});
  expect(result.data).toMatchObject({current:{rows:expect.arrayContaining([
    expect.objectContaining({key:"01",stats:expect.objectContaining({proposals:1})})
  ])}});
  expect(f.proposal).toHaveBeenCalledWith(expect.objectContaining({
    where:{venueId:"A",startDate:{gte:new Date("2026-01-01"),lt:new Date("2027-01-01")}}
  }));
});
