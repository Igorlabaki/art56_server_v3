import type { Prisma, Proposal } from "@prisma/client";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lockProposalAuditSnapshot, proposalAuditContext, recordProposalAudit } from "./proposal-audit";

const proposal = {
    id: "budget", venueId: "space", type: "EVENT", eventCategory: null, rentalCategoryId: null,
    trafficSource: "OTHER", guestNumber: 20, startDate: new Date("2027-01-02T18:00:00Z"),
    endDate: new Date("2027-01-02T23:00:00Z"), approved: false, basePrice: 2000,
    extraHoursQty: 2, extraHourPrice: 300, extraHourPriceCents: null, extraHourCourtesyQuantity: 0,
    exemptGuestCount: 0, halfGuestCount: 0, totalAmount: 2600, discountPercent: 0, discountAmount: 0,
    completeClientName: "Pessoa privada", email: "private@example.invalid", publicCode: "PUBLIC00",
} as Proposal;

const inRequest = (write: () => Promise<void>) => new Promise<void>((resolve, reject) => {
    proposalAuditContext({ headers: {}, user: { id: "actor" } } as unknown as Request, {} as Response,
        () => { void write().then(resolve, reject); });
});

function fixture() {
    const create = vi.fn();
    const db = {
        $queryRaw: vi.fn().mockResolvedValue([{ venueId: "space" }]),
        proposal: { findUniqueOrThrow: vi.fn().mockResolvedValue(proposal) },
        proposalService: { findMany: vi.fn().mockResolvedValue([]) },
        venueAuditEvent: { create },
    } as unknown as Prisma.TransactionClient;
    return { db, create };
}

afterEach(() => vi.unstubAllEnvs());

describe("proposal audit", () => {
    it("records actual monetary and courtesy differences without copying client information", async () => {
        const { db, create } = fixture();
        await inRequest(async () => {
            const before = await lockProposalAuditSnapshot(db, proposal.id);
            await recordProposalAudit(db, "PROPOSAL_UPDATED", {
                ...proposal, extraHoursQty: 0, extraHourCourtesyQuantity: 2,
                totalAmount: 1800, discountPercent: 10, discountAmount: 200,
            }, before);
        });
        expect(create).toHaveBeenCalledTimes(1);
        const event = create.mock.calls[0][0].data;
        expect(event).toMatchObject({ actorId: "actor", venueId: "space", category: "COMMERCIAL", result: "APPLIED" });
        expect(event.changes).toEqual(expect.arrayContaining([
            { field: "discountPercent", before: 0, after: 10 },
            { field: "discountAmountCents", before: 0, after: 20000 },
            { field: "extraHourCourtesyQuantity", before: 0, after: 2 },
            { field: "totalAmountCents", before: 260000, after: 180000 },
        ]));
        expect(JSON.stringify(event)).not.toMatch(/private@example|PUBLIC00|Pessoa privada/);
    });

    it("ignores a no-op and still records another space", async () => {
        vi.stubEnv("VENUE_AUDIT_SPACE_IDS", "unrelated");
        const { db, create } = fixture();
        await inRequest(async () => {
            const before = await lockProposalAuditSnapshot(db, proposal.id);
            await recordProposalAudit(db, "PROPOSAL_UPDATED", proposal, before);
            await recordProposalAudit(db, "PROPOSAL_CREATED", { ...proposal, venueId: "other" }, null);
        });
        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0][0].data).toMatchObject({ venueId: "other", action: "PROPOSAL_CREATED" });
    });
});
