import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { sign } from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    venue: { findUnique: vi.fn() },
    userVenuePermission: { findFirst: vi.fn() },
    venueAuditEvent: { findFirst: vi.fn(), findMany: vi.fn() },
}));
vi.mock("../services/prisma-client", () => ({ default: db }));

import { venueAuditRoutes } from "./venue-audit";

const secret = "local-test-only";
const member = { permissions: "VIEW_VENUE_LOGS,VIEW_VENUE_PROPOSALS" };

async function request(path: string) {
    const app = express();
    app.use("/venue/:venueId/audit-events", venueAuditRoutes);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
            headers: { Authorization: `Bearer ${sign({ id: "actor" }, secret)}`, Connection: "close" },
        });
        return { status: response.status, body: await response.json() };
    } finally {
        server.close();
    }
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("JWT_SECRET_KEY", secret);
    vi.stubEnv("VENUE_AUDIT_SPACE_IDS", "space,other");
    db.venue.findUnique.mockResolvedValue({ id: "space", organizationId: "org" });
    db.userVenuePermission.findFirst.mockResolvedValue(member);
    db.venueAuditEvent.findMany.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe("venue audit authorization", () => {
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
});
