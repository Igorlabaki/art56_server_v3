import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { sign } from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    venue: { findUnique: vi.fn() },
    userVenuePermission: { findFirst: vi.fn() },
    venueAuditEvent: { findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn() },
    user: { findMany: vi.fn() },
}));
vi.mock("../services/prisma-client", () => ({ default: db }));

import { venueAuditRoutes } from "./venue-audit";

const secret = "local-test-only";
const member = { permissions: "VIEW_VENUE_LOGS,VIEW_VENUE_PROPOSALS" };

async function request(path: string, authenticated = true) {
    const app = express();
    app.use("/venue/:venueId/audit-events", venueAuditRoutes);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
            headers: {
                ...(authenticated ? { Authorization: `Bearer ${sign({ id: "actor" }, secret)}` } : {}),
                Connection: "close",
            },
        });
        return { status: response.status, body: await response.json() };
    } finally {
        server.close();
    }
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("JWT_SECRET_KEY", secret);
    db.venue.findUnique.mockResolvedValue({ id: "space", organizationId: "org" });
    db.userVenuePermission.findFirst.mockResolvedValue(member);
    db.venueAuditEvent.findMany.mockResolvedValue([]);
    db.venueAuditEvent.groupBy.mockResolvedValue([]);
    db.user.findMany.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe("venue audit authorization", () => {
    it("lists authorized events without an allowlist and ignores a leftover environment list", async () => {
        vi.stubEnv("VENUE_AUDIT_SPACE_IDS", "unrelated");
        const response = await request("/venue/space/audit-events");
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ enabled: true, items: [] });
        expect(db.venueAuditEvent.findMany).toHaveBeenCalled();
    });

    it("rejects a request without a session", async () => {
        expect((await request("/venue/space/audit-events", false)).status).toBe(401);
        expect(db.venueAuditEvent.findMany).not.toHaveBeenCalled();
    });

    it("requires a current venue membership before querying historical data", async () => {
        db.userVenuePermission.findFirst.mockResolvedValue(null);
        expect((await request("/venue/other/audit-events")).status).toBe(403);
        expect(db.venueAuditEvent.findMany).not.toHaveBeenCalled();
    });

    it("does not expose commercial records without permission to view amounts", async () => {
        const result = await request("/venue/space/audit-events?category=COMMERCIAL");
        expect(result).toMatchObject({ status: 200, body: { items: [] } });
        expect(db.venueAuditEvent.findMany).not.toHaveBeenCalled();
    });

    it("checks the cursor in the same scope and permissions as the listing", async () => {
        const cursor = "17038dcc-a70e-4d52-980b-85ec23a79ee3";
        db.venueAuditEvent.findFirst.mockResolvedValue(null);
        expect((await request(`/venue/space/audit-events?cursor=${cursor}`)).status).toBe(404);
        expect(db.venueAuditEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "space", id: cursor, category: { in: ["PROPOSALS"] } }),
        }));
        expect(db.venueAuditEvent.findMany).not.toHaveBeenCalled();
    });

    it("requires the same venue and domain authorization for a direct event lookup", async () => {
        const id = "17038dcc-a70e-4d52-980b-85ec23a79ee3";
        db.venueAuditEvent.findFirst.mockResolvedValue(null);
        expect((await request(`/venue/space/audit-events/${id}`)).status).toBe(404);
        expect(db.venueAuditEvent.findFirst).toHaveBeenCalledWith({
            where: { venueId: "space", id, category: { in: ["PROPOSALS"] } },
        });
    });

    it("counts the full filtered result and excludes denied attempts from effective benefits", async () => {
        db.userVenuePermission.findFirst.mockResolvedValue({ permissions: member.permissions + ",VIEW_AMOUNTS" });
        db.venueAuditEvent.groupBy.mockResolvedValue([
            { category: "COMMERCIAL", result: "APPLIED", _count: { _all: 51 } },
            { category: "COMMERCIAL", result: "DENIED", _count: { _all: 3 } },
        ]);
        db.venueAuditEvent.findMany.mockImplementation(async ({ select }) => select
            ? [{ changes: [{ field: "discountPercent", before: 0, after: 10 }, { field: "halfGuestCount", before: 0, after: 2 }] }]
            : [{ id: "17038dcc-a70e-4d52-980b-85ec23a79ee3", actorId: null }]);
        const response = await request("/venue/space/audit-events?includeSummary=1&limit=1&q=historical&fromDay=2026-12-01&untilDay=2026-12-31");
        expect(response.status).toBe(200);
        expect(response.body.summary).toEqual({ total: 54, discountsAndCourtesies: 1, otherCommercial: 50, denied: 3 });
        expect(response.body.effectivePeriod).toEqual({
            from: "2026-12-01T03:00:00.000Z", until: "2027-01-01T03:00:00.000Z", timeZone: "America/Sao_Paulo",
        });
        expect(db.venueAuditEvent.groupBy).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "space", resourceId: { startsWith: "historical" } }),
        }));
    });

    it("reuses the initial cutoff and rejects a token used with a different filter", async () => {
        const id = "17038dcc-a70e-4d52-980b-85ec23a79ee3";
        const occurredAt = new Date("2026-12-01T12:00:00.000Z");
        db.venueAuditEvent.findMany.mockResolvedValue([{ id, actorId: null }, { id: "other", actorId: null }]);
        const url = "/venue/space/audit-events?limit=1";
        const first = await request(url);
        expect(first.body.nextCursor).toBe(id);
        const initialWhere = db.venueAuditEvent.findMany.mock.calls[0][0].where;
        db.venueAuditEvent.findFirst.mockResolvedValue({ id, occurredAt });
        expect((await request(`${url}&pageToken=${first.body.nextPageToken}`)).status).toBe(200);
        const nextWhere = db.venueAuditEvent.findMany.mock.calls[1][0].where;
        expect(nextWhere.occurredAt).toEqual(initialWhere.occurredAt);
        expect(nextWhere.OR).toEqual([{ occurredAt: { lt: occurredAt } }, { occurredAt, id: { lt: id } }]);
        expect((await request(`${url}&q=changed&pageToken=${first.body.nextPageToken}`)).status).toBe(404);
        expect((await request(`${url}&pageToken=${first.body.currentPageToken}`)).status).toBe(200);
        expect(db.venueAuditEvent.findMany.mock.calls[2][0].where).toEqual(initialWhere);
    });

    it("shows documentation logs only with venue logs and documentation management", async () => {
        db.userVenuePermission.findFirst.mockResolvedValue({ permissions: "VIEW_VENUE_LOGS,MANAGE_VENUE_DOCUMENTATION" });
        expect((await request("/venue/space/audit-events?category=DOCUMENTATION")).status).toBe(200);
        expect(db.venueAuditEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "space", category: { in: ["DOCUMENTATION"] } }),
        }));
        db.venueAuditEvent.findMany.mockClear();
        db.userVenuePermission.findFirst.mockResolvedValue({ permissions: "VIEW_VENUE_LOGS,VIEW_VENUE_PROPOSALS" });
        expect((await request("/venue/space/audit-events?category=DOCUMENTATION")).body).toMatchObject({ items: [] });
        expect(db.venueAuditEvent.findMany).not.toHaveBeenCalled();
        db.userVenuePermission.findFirst.mockResolvedValue({ permissions: "MANAGE_VENUE_DOCUMENTATION" });
        expect((await request("/venue/space/audit-events")).status).toBe(403);
    });

    it("suggests people exclusively from actors appearing in authorized event categories", async () => {
        db.venueAuditEvent.groupBy.mockResolvedValue([{ actorId: "visible" }]);
        db.user.findMany.mockResolvedValue([{ id: "visible", username: "Ana" }]);
        expect((await request("/venue/space/audit-events/people?name=An")).body).toEqual({ people: [{ id: "visible", label: "Ana" }] });
        expect(db.venueAuditEvent.groupBy).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "space", category: { in: ["PROPOSALS"] } }),
        }));
        expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: { in: ["visible"] }, username: { contains: "An" } },
            select: { id: true, username: true },
        }));
    });
});
