import { it, expect, vi } from "vitest";
import { commercial } from "./analytics";
import { cacheReader } from "./cache";
import { execute } from "./read";
import { DB, Session, sign } from "./policy";
const s: Session = {
  venueId: "A",
  userId: "U",
  organizationId: "O",
  revision: "1",
  grant: "G",
  key: "fixture",
  label: "Casa de teste",
  modes: ["analytics", "finance", "records", "cache"],
  scopes: ["finance:read", "commercial:read", "records:read"],
  rights: [
    "USE_MCP",
    "VIEW_VENUE_ANALYSIS",
    "VIEW_VENUE_SERVICES",
    "VIEW_MCP_FINANCE",
    "VIEW_PROPOSAL_PAYMENTS",
    "VIEW_MCP_RECORDS",
  ],
};
const rows = Array.from({ length: 20 }, (_, i) => ({
  id: String(i),
  startDate: new Date("2026-04-14T12:00Z"),
  createdAt: new Date("2026-04-01T18:00Z"),
  eventCategory: "OTHER",
  trafficSource: "GOOGLE",
  approved: i < 10,
  guestNumber: 60,
  totalAmount: 1000,
  amountPaid: 500,
}));
const closed = rows.slice(0, 10);
it("rounds contracted revenue once after summing like the dashboard", () => {
  const fraction = closed.map((x) => ({ ...x, totalAmount: 100.001 }));
  expect(commercial(fraction, {} as never).summary.find((x) => x.key === "contractedRevenue")?.value).toBe(
    100001,
  );
});
const db = {
  proposal: {
    findMany: async ({ where }: { where: { approved?: boolean } }) => (where.approved ? closed : rows),
  },
  payment: {
    findMany: async () =>
      closed.map((r) => ({
        venueId: "A",
        proposal: { venueId: "A" },
        proposalId: r.id,
        amount: 500,
        paymentDate: r.startDate,
      })),
  },
  proposalService: {
    findMany: async () =>
      closed.map((r) => ({
        proposalId: r.id,
        serviceId: "led",
        amount: 50,
        service: { venueId: "A", name: "LED" },
      })),
  },
} as unknown as DB;
const name = "get_commercial_analytics",
  args = { year: 2026, month: 4 };
it("reconciles sales, payments, balances, lead time and service coverage", async () => {
  const read = async (n: string, params: object) =>
    (await execute(db, s, "get_" + n, { ...args, ...params })).data;
  expect(
    await read("commercial_analytics", { dimension: "event_category", secondary: "declared_source" }),
  ).toMatchObject({ current: { rows: [{ key: "OTHER/GOOGLE" }] } });
  expect(await read("financial_summary", { mode: "flow" })).toMatchObject({
    rows: [{ receivedCents: 500000 }],
  });
  expect(await read("financial_summary", { mode: "cohort" })).toMatchObject({
    rows: [{ contractedCents: 1000000, outstandingCents: 500000 }],
  });
  expect(await read("service_analytics", {})).toMatchObject({
    rows: [{ name: "LED", contracts: 10, revenueCents: 50000, adherence: null }],
  });
  expect((await execute(db, s, "get_lead_time", { year: 2026, basis: "proposal" })).data).toMatchObject({
    meanDays: 13,
  });
  const detail = await read("commercial_records", {});
  expect(JSON.stringify(detail)).not.toContain("proposalId");
  expect(detail).toMatchObject({ rows: expect.any(Array) });
  await expect(execute(db, s, "get_lead_time", { year: 2026, basis: "contract" })).rejects.toThrow(
    "NO_COVERAGE",
  );
});
it("does not share aggregate cache across memberships, source changes or failure", async () => {
  const memory = new Map<string, unknown>();
  const store = vi.fn(async (...args: (string | number)[]) => {
    if (args[0] === "SET") {
      memory.set(String(args[1]), args[2]);
      return "OK";
    }
    return memory.get(String(args[1]));
  });
  const load = vi.fn(() => execute(db, s, name, args));
  const reader = cacheReader(store);
  expect((await reader(s, name, args, load)).cacheStatus).toBe("bypass");
  memory.set("mcp:v2:revision:A", "r1");
  expect((await reader(s, name, args, load)).cacheStatus).toBe("miss");
  expect((await reader(s, name, args, load)).cacheStatus).toBe("hit");
  expect((await reader({ ...s, revision: "2" }, name, args, load)).cacheStatus).toBe("miss");
  memory.set("mcp:v2:revision:A", "r2");
  expect((await reader(s, name, args, load)).cacheStatus).toBe("miss");
  store.mockRejectedValueOnce(Error());
  expect((await reader(s, name, args, load)).cacheStatus).toBe("bypass");
  expect(sign(s, "x")).not.toEqual(sign({ ...s, venueId: "B" }, "x"));
});
