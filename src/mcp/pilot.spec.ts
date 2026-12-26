import { describe, it, expect, vi } from "vitest";
import express from "express";
import { once } from "node:events";
import { AddressInfo } from "node:net";
import { createRouter, Runtime } from "./http";
import { DB, Session, allowed, tools, schemas, sign } from "./policy";
import { execute } from "./read";
import { minutes } from "./schedule";
import { commercial } from "./analytics";

const session: Session = {
  userId: "user",
  venueId: "A",
  organizationId: "org",
  revision: "1",
  grant: "pilot",
  label: "Casa A",
  key: "synthetic-only",
  scopes: [...new Set(Object.values(tools).flatMap((t) => t[1]))],
  rights: [
    "USE_MCP",
    "VIEW_PROPOSAL_PAYMENTS",
    "VIEW_VENUE_AMENITIES",
    "VIEW_VENUE_CALENDAR",
    "VIEW_VENUE_SERVICES",
    "VIEW_VENUE_RULES",
    "VIEW_VENUE_PROPOSALS",
    ...new Set(Object.values(tools).flatMap((t) => t[2])),
  ],
  modes: ["analytics", "quote", "records", "finance"],
};
const empty = { findMany: async () => [] };
const category = {
  id: "c",
  name: "Diária",
  venueId: "A",
  proposalType: "EVENT",
  unit: "PER_HOUR",
  rateCents: 10000,
  weekdays: "0,1,2,3,4,5,6",
  stay: false,
  minimumMinutes: 60,
  minimumCents:null, publicEnabled:false,
};
const db = {
  venue: {
    findFirst: async () => ({ id: "A", name: "Casa A", maxGuest: 120, rentalCategoriesPublicEnabled:false, hasOvernightStay: false, city: "SP" }),
  },
  venueRentalCategory: { findMany: async () => [category] },
  venueRule: empty,
  venueAmenity: empty,
  service: empty,
  seasonalFee: empty,
  minimumPricePeriod: empty,
  dateEvent: empty,
  proposal: empty,
  proposalService: empty,
  payment: empty,
} as unknown as DB;
const run = (name: string, args = {}, reader = db) => execute(reader, session, "get_" + name, args);
describe("MCP · synthetic pilot", () => {
  it("intersects permissions, finance and consent", () => {
    expect(allowed(session)).toHaveLength(12);
    expect(allowed({ ...session, rights: ["ADMIN"] })).toEqual([]);
    expect(allowed({ ...session, scopes: [] })).toEqual(["get_data_capabilities", "get_metric_definitions"]);
    expect(allowed({ ...session, modes: [] })).not.toContain("get_commercial_records");
  });
  it("returns an empty dictionary for context-only access and rejects restricted filters", async () => {
    const limited = { ...session, rights: ["USE_MCP", "VIEW_VENUE_INFO"], scopes: ["context:read"] };
    const lookup = (args: object) => execute(db, limited, "get_metric_definitions", args);
    await expect(lookup({})).resolves.toMatchObject({ data: { definitions: [] } });
    await expect(lookup({ group: "finance" })).rejects.toThrow("UNSUPPORTED");
  });
  it.each([
    ["business_context", {}],
    ["data_capabilities", {}],
    ["metric_definitions", {}],
    ["commercial_analytics", { year: 2026 }],
    ["occupancy", { year: 2026 }],
    ["availability", { start: "2028-02-01", horizonDays: 30 }],
    ["visit_analytics", { year: 2026 }],
    ["pricing", { mode: "catalog" }],
    ["commercial_records", { year: 2026 }],
    ["financial_summary", { year: 2026, mode: "flow" }],
    ["financial_summary", { year: 2026, mode: "cohort" }],
    ["service_analytics", { year: 2026 }],
    ["lead_time", { year: 2026, basis: "proposal" }],
  ] as const)("validates input and output for %s", async (name, args) => {
    try {
      expect(await run(name, args)).toHaveProperty("data");
    } catch (e) {
      console.log(name, schemas["get_" + name + "_out"].valid.errors?.slice(0, 2));
      throw e;
    }
  });
  it("does not infer hours or overwrite false", async () => {
    expect((await run("business_context")).data).toMatchObject({ hours: null, hasOvernightStay: false });
    await expect(run("business_context", { venueId: "B" })).rejects.toThrow("INVALID_ARGUMENT");
    await expect(run("commercial_analytics", { start: "2026-02-30", end: "2026-03-01" })).rejects.toThrow(
      "INVALID_ARGUMENT",
    );
  });
  it("invalidates paginated references on source change", async () => {
    const items = Array.from({ length: 32 }, (_, i) => ({ id: String(i), name: "Item " + i }));
    const reader = { ...db, venueAmenity: { findMany: async () => items } } as unknown as DB;
    const first = await run("business_context", {}, reader);
    if (!("next" in first.data) || !Array.isArray(first.data.next)) throw Error();
    const cursor = first.data.next[0];
    expect((await run("business_context", cursor, reader)).data).toMatchObject({
      features: [{ label: "Item 30" }, { label: "Item 31" }],
    });
    items.pop();
    await expect(run("business_context", cursor, reader)).rejects.toThrow("STALE_CURSOR");
  });
  it("uses official category calculation, refusing a foreign ref", async () => {
    const args = {
      mode: "quote",
      categoryRef: sign(session, "rental_categories", "c"),
      date: "2028-02-01",
      startTime: "12:00",
      durationMinutes: 120,
      guestCount: 50,
      proposalType: "EVENT",
    };
    expect((await run("pricing", args)).data).toMatchObject({ totalCents: 20000 });
    await expect(
      run("pricing", { ...args, categoryRef: sign({ ...session, venueId: "B" }, "rental_categories", "c") }),
    ).rejects.toThrow();
  });
  it("merges overlaps and counts single sales", () => {
    const span = (m: number, type: string) => ({
      startDate: new Date(m * 60000),
      endDate: new Date((60 + m) * 60000),
      type,
    });
    expect(minutes([span(0, "EVENT"), span(30, "OTHER")], 0, 120 * 60000).total).toBe(90);
    const sale = {
      startDate: new Date(),
      totalAmount: 100,
      guestNumber: 80,
      approved: true,
      eventCategory: "OTHER",
      trafficSource: "OTHER",
    };
    expect(commercial([sale], {} as never).summary.at(-1)?.value).toBe(10000);
    expect(commercial(Array(5).fill(sale), {} as never).summary.at(-1)?.value).toBe(50000);
  });
  it("serves authenticated HTTP, blocks spoofed tenant, origin and revocation in flight", { timeout: 30000 }, async () => {
    let revoked = false;
    const auth = vi.fn(async (token: string) => (token === "test" && !revoked ? session : null));
    const rt = {
      issuer: "https://id.example",
      origins: ["https://chat.example"],
      authenticate: auth,
      audit: vi.fn(),
      acquire: async () => true,
      release: vi.fn(),
      quota: async () => true,
      reader: { $transaction: async (fn: (d: DB) => unknown) => fn(db) },
    } as unknown as Runtime;
    const app = express(),
      server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      rt.resource = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/mcp/v1";
      app.use(createRouter(rt));
      const post = (method: string, params: object = {}, token = "test", headers = {}) =>
        fetch(rt.resource, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer " + token,
            ...headers,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: method.startsWith("notifications/") ? undefined : 1,
            method,
            params,
          }),
        });
      expect((await post("tools/list", {}, "invalid")).status).toBe(401);
      expect((await post("tools/list", {}, "test", { origin: "https://bad.example" })).status).toBe(403);
      vi.mocked(rt.release).mockRejectedValueOnce(new Error("release failed"));
      expect((await post("tools/list")).status).toBe(503);
      const list = await post("tools/list");
      expect(list.status).toBe(200);
      expect(await list.text()).toContain("get_business_context");
      const modern = (method: string, args = {}) =>
        post(
          method,
          {
            ...args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
            },
          },
          "test",
          {
            "mcp-method": method,
            "mcp-protocol-version": "2026-07-28",
            ...(method === "tools/call" ? { "mcp-name": "get_business_context" } : {}),
          },
        );
      expect(await (await modern("tools/list")).text()).toContain("get_business_context");
      expect(await (await modern("server/discover")).text()).toContain("supportedVersions");
      expect(
        await (await modern("tools/call", { name: "get_business_context", arguments: {} })).text(),
      ).toContain("Casa A");
      expect((await post("tools/list", {}, "test", { "mcp-protocol-version": "2024-10-07" })).status).toBe(
        400,
      );
      expect(
        await (
          await post("initialize", {
            protocolVersion: "2025-11-25",
            clientInfo: { name: "pilot", version: "1" },
            capabilities: {},
          })
        ).text(),
      ).toContain("2025-11-25");
      expect((await post("notifications/initialized")).status).toBe(202);
      const call = (args = {}) => post("tools/call", { name: "get_business_context", arguments: args });
      expect(await (await call()).text()).toContain("Casa A");
      expect(await (await call({ venueId: "B" })).text()).toContain("INVALID_ARGUMENT");
      const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");
      const client = new Client({ name: "eventhub-pilot", version: "1.0.0" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(rt.resource), {
            requestInit: { headers: { Authorization: "Bearer test" } },
          }),
        );
        const catalog = await client.listTools();
        expect(catalog.tools).toHaveLength(12);
        const profile = await client.callTool({ name: "get_business_context", arguments: {} });
        expect(profile.structuredContent.data.identity).toBe("Casa A");
        const expanded = { ...session, privateAR756:true, availability:true, occupancy:true, commercialStudies:true };
        auth.mockImplementation(async () => expanded);
        expect((await client.listTools()).tools).toHaveLength(9);
        const dates = { mode:"day", start:"2099-11-01", horizonDays:180 };
        const availability = await client.callTool({name:"get_availability", arguments:dates});
        expect(availability.structuredContent.data.days).toHaveLength(180);
        const usage = await client.callTool({name:"get_occupancy", arguments:{year:2024,group:"timeBand",comparison:"previousYear"}});
        expect(usage.structuredContent.data.current.groups).toHaveLength(12);
        const full={...expanded,pricing:true,services:true,scopes:[...expanded.scopes,"services:read"]};
        auth.mockImplementation(async()=>full);
        expect((await client.listTools()).tools).toHaveLength(11);
        for(const name of ["get_pricing","get_service_catalog"]){
          const result=await client.callTool({name,arguments:{mode:"catalog"}});
          expect(result.structuredContent).toMatchObject({schemaVersion:"2.2",data:{complete:true}});
        }
        auth.mockResolvedValueOnce(full).mockResolvedValueOnce({...full,services:false});
        expect((await post("tools/call",{name:"get_service_catalog",arguments:{mode:"catalog"}})).status).toBe(401);
        auth.mockResolvedValueOnce(expanded).mockResolvedValueOnce({...expanded,availability:false});
        expect((await post("tools/call",{name:"get_availability",arguments:dates})).status).toBe(401);
        expect(JSON.stringify(vi.mocked(rt.audit).mock.calls)).not.toContain(dates.start);
        auth.mockImplementation(async (token:string) => token==="test" && !revoked ? session : null);
      } finally {
        await client.close();
      }
      auth.mockImplementationOnce(async () => {
        revoked = true;
        return session;
      });
      expect((await call()).status).toBe(401);
      expect(JSON.stringify(vi.mocked(rt.audit).mock.calls)).not.toContain("Casa A");
      expect(JSON.stringify(vi.mocked(rt.audit).mock.calls)).not.toContain("synthetic-only");
      revoked = false;
      rt.acquire = async () => false;
      expect((await call()).status).toBe(429);
      expect((await post("tools/list", { oversize: "x".repeat(17000) })).status).toBe(413);
    } finally {
      server.close();
    }
  });
});
